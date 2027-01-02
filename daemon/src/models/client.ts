import type { ErrorCode } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { Clock, RedactHit, Redactor } from '../ports.ts';
import { type Breakers, profileKey } from './breakers.ts';
import type { Catalogue, Denial } from './catalogue.ts';
import { type Chain, type Target, effortFor } from './chain.ts';
import { type Failure, type Lost, classify, movesOn, retryable } from './errors.ts';
import type { Health } from './health.ts';
import { type Clean, inTexts, placeMarks, redactRequest, sealState, targetOf, toWire } from './outbound.ts';
import { IMAGE_TOKENS, PLAIN_RATIO, type PriceBook } from './prices.ts';
import { type EndpointProfile, type Profile, runsHere } from './profiles.ts';
import type { ProxyUsage } from './proxy-usage.ts';
import { isClaudeProxy } from './switch-policy.ts';
import { quietLog } from './quiet-log.ts';
import { type ShapeCheck, isPlain, schemaPrompt, shapeCheck } from './schema.ts';
import { Changed, type Made, Passed, type Ticket, TicketDesk, Unsettled } from './ticket.ts';
import { Transport, connectionCode, quotaIn } from './transport.ts';
import type {
  Bill,
  ChainOrder,
  ContentBlock,
  ModelClient,
  ModelEvent,
  ModelInfo,
  ModelRef,
  ModelRequest,
  QuotaSeen,
  Skipped,
  TokenUsage,
  Wire,
} from './types.ts';
import { type VendorList, assumedFree, unbilled } from './vendor-list.ts';
import type { AdapterLoader, WireCall, WireEvent } from './wire.ts';

/** A wait this short is worth it: the same model is asked once more. */
const SHORT_WAIT_MS = 5_000;
/** A timer can end a moment before the clock says so. */
const EARLY_MS = 50;
/** A picture can take two minutes and more, and not a byte of it comes before it is done. */
const PICTURE_MS = 5 * 60_000;
/** Settings or a price that change this often while one request waits for its budget are not to be built on. */
const BUILDS = 3;
const UNSETTLED = 'What a request cost could not be written down, so this run asks no model again.';
const NOTHING: TokenUsage = { input: 0, cachedRead: 0, cacheWrite: 0, output: 0, units: {} };

type Outcome =
  | { kind: 'done' }
  | { kind: 'gone' }
  /** Something came in its way while the budget was asked. */
  | { kind: 'passed'; skipped: Skipped }
  /** The settings or the price it was made with are not in force any more. It did not leave. */
  | { kind: 'changed'; skipped: Skipped }
  /** What it cost could not be written down. */
  | { kind: 'unsettled'; hadOutput: boolean }
  /** The answer had not the shape that was asked for. */
  | { kind: 'shape'; detail: string }
  /** Its connection broke before any answer, and it is asked once more. */
  | { kind: 'again' }
  | { kind: 'failed'; failure: Failure; hadOutput: boolean; isPaid: boolean };
type Finish = Extract<WireEvent, { type: 'finish' }>;
type Declined = Extract<WireEvent, { type: 'declined' }>;

/** What stays the same for every attempt of one request. */
interface Job {
  req: ModelRequest;
  clean: Clean;
  /** Null when no shape was asked for. */
  check: ShapeCheck | null;
  pictures: Map<string, { bytes: Uint8Array; mediaType: string }>;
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

interface FallbackClientOptions {
  proxyUsage: ProxyUsage;
  clock: Clock;
  log: () => Logger;
  redactor: () => Redactor;
  /** The one place that gives the bytes of a picture: a copy made for models, never what came (L48, rule 14). */
  picture: (blob: string) => Promise<{ bytes: Uint8Array; mediaType: string }>;
  /** The last hand on a text for this model: a value of the vault that it alone may read (R-728). */
  fill?: (text: string, by: { thread: string; provider: string; isLocal: boolean }) => string;
  breakers: Breakers;
  prices: PriceBook;
  catalogue: Catalogue;
  list: VendorList;
  health: Health;
  chain: Chain;
  load: AdapterLoader;
  /** Counts what was taken out of a request, by kind. */
  redacted: (hits: RedactHit[]) => void;
  /** The time that a provider gives with an answer over TLS, and when its request had left. */
  dated?: (who: string, date: string | null, askedAt: number) => void;
}

export class FallbackClient implements ModelClient {
  readonly #o: FallbackClientOptions;
  readonly quota = new Map<string, QuotaSeen>();
  order: ChainOrder | null = null;
  readonly #desk: TicketDesk;

  constructor(o: FallbackClientOptions) {
    this.#o = { ...o, log: quietLog(o.log) };
    this.#desk = new TicketDesk(o);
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
      if (req.aside !== true) health.set('order', 'ok', '');
      const detail = 'it was left out when the models were put in order';
      return {
        refs: wanted,
        left: [...told, ...silent.map((ref) => ({ ref, why: 'left_out' as const, detail }))],
      };
    } catch (e) {
      log().error('models.order', e);
      if (req.aside !== true)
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
      o: Partial<Omit<Extract<ModelEvent, { type: 'error' }>, 'type' | 'code' | 'detail'>> = {},
    ): ModelEvent => ({ type: 'error', code, retryable: retryable(code), hadOutput: false, detail, ...o });
    /** What the failures on the way mean for whoever would ask again. */
    const marks: { lost?: Lost; paid?: ModelRef[] } = {};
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
      if (clean.output !== null) check = shapeCheck(clean.output, req.mayHaveMore);
    } catch (e) {
      if (!(e instanceof XinuError)) throw e;
      yield failed(e.code, e.message);
      return;
    }
    const job: Job = { req, clean, check, pictures: new Map(), signal };
    const { refs, left } = this.#ordered(req);
    const passed: Skipped[] = [];
    /** Those that were left because a limit was reached, before this request and in it. */
    const limits = () =>
      this.#o.chain.limited([...(req.left ?? []), ...[...left, ...passed].map((s) => s.ref)]);
    let limited = limits();
    const codes = new Map<Skipped, ErrorCode>();
    const asked = new Set<string>();
    let attempt = 0;
    let hasWaited = false;
    const turns = [...refs];
    for (let entry = turns.shift(); entry !== undefined; entry = turns.shift()) {
      let waited = false;
      let repeated = false;
      let misshapen = false;
      let builds = 0;
      let wanted = entry;
      for (let first = true; ; first = false) {
        if (signal.aborted) return;
        if (this.#desk.broken(req.attempts)) {
          yield failed('accounting_failed', UNSETTLED);
          return;
        }
        let target: Target | Skipped;
        try {
          target = await this.#o.chain.target(wanted, req);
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
        const barred = first
          ? (this.#o.chain.barred(limited, target) ?? this.#o.chain.proxyFallback(passed, target))
          : null;
        if (barred !== null) {
          passed.push(barred);
          break;
        }
        const { ref, profile } = target;
        wanted = ref;
        const out = yield* this.#attempt(target, job, attempt + 1, { passed, mayRepeat: !repeated });
        if (out.kind === 'changed' && ++builds < BUILDS) continue;
        attempt += 1;
        if (out.kind === 'done' || out.kind === 'gone') return;
        if (out.kind === 'again') {
          repeated = true;
          continue;
        }
        if (out.kind === 'unsettled') {
          yield failed('accounting_failed', UNSETTLED, { ref, hadOutput: out.hadOutput });
          return;
        }
        if (out.kind === 'passed' || out.kind === 'changed') {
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
        if (failure.lost !== undefined) marks.lost = failure.lost;
        if (out.isPaid) marks.paid = [...(marks.paid ?? []), ref];
        // What a limit leads to is written down for the real bots alone, so nothing would hold the next one to it (R-148).
        const isHeld =
          req.aside === true && (failure.code === 'provider_quota' || failure.cools === 'profile');
        // Nobody makes a second picture for one that may be paid already.
        const isOver = req.picture !== undefined && out.isPaid;
        if (hadOutput || isHeld || isOver || !(movesOn(failure.code) || failure.misplaced === true)) {
          const { refusal } = failure;
          yield failed(failure.code, `${ref.provider}: ${failure.detail}`, {
            ...{ ref, hadOutput, ...marks },
            ...(refusal === undefined ? {} : { refusal }),
          });
          return;
        }
        const wait = (failure.until ?? Infinity) - this.#o.clock.now();
        if (failure.code !== 'provider_capacity' || waited || wait > SHORT_WAIT_MS) {
          fail(failure.code, failure.detail);
          break;
        }
        waited = true;
        hasWaited = true;
        this.#o.log().info('models.wait', { provider: ref.provider, profile: profile.profile, ms: wait });
        await this.#pause(wait, signal);
      }
      limited.push(...this.#o.chain.limited(passed.slice(-1).map((s) => s.ref)));
      if (turns.length > 0 || hasWaited) continue;
      // Nobody has answered, and some are back in a moment: that is waited for once, and they have their turn again.
      const back = this.#o.chain.soon(passed, SHORT_WAIT_MS);
      if (back.skips.length === 0) continue;
      hasWaited = true;
      this.#o.log().info('models.wait', { entries: back.skips.length, ms: back.ms });
      await this.#pause(back.ms + EARLY_MS, signal);
      for (const s of back.skips) passed.splice(passed.indexOf(s), 1);
      turns.push(...back.skips.map((s) => s.ref));
      asked.clear();
      limited = limits();
    }
    const { code, detail, ...rest } = this.#o.chain.exhausted([...passed, ...left], codes, req);
    yield failed(code, detail, { ...rest, ...marks });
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
      pictures.set(blob, await this.#o.picture(blob));
    }
    const { profile, entry, key } = t;
    const to = targetOf(profile, entry.model, key);
    const by = { thread: req.threadId, provider: profile.provider, isLocal: runsHere(profile) };
    const { fill } = this.#o;
    const sent = toWire(clean.messages, to, pictures);
    const messages = fill === undefined ? sent : inTexts(sent, (text) => fill(text, by));
    const marked = placeMarks(clean.system, messages, entry.cache?.maxMarks ?? 0);
    const native = clean.output !== null && entry.structured && isPlain(clean.output);
    if (clean.output !== null && !native) {
      const words = schemaPrompt(clean.output);
      marked.messages.push({ role: 'user', content: [{ type: 'text', text: words }], mark: false });
    }
    const longCache = req.cacheTtl === 'long' && livesLong(profile.wire, marked);
    const call: WireCall = {
      ...{ baseUrl: profile.baseUrl, key, model: entry.model, ...marked, tools: clean.tools, transport },
      maxOutputTokens: Math.min(req.maxOutputTokens, entry.maxOutputTokens),
      effort: effortFor(entry.efforts, req.effort ?? 'medium'),
      longCache,
      schema: native ? clean.output : null,
      ...(req.picture === undefined ? {} : { picture: req.picture }),
    };
    return { call, to };
  }

  /** What the budget is asked about. Throws when the request does not fit into the window of this model. */
  #size(
    { ref, entry }: Target,
    { clean, pictures }: Job,
    bytes: number,
    maxOutputTokens: number,
  ): Made['size'] {
    const shown = clean.messages.flatMap((m) => images(m.content));
    const pictureBytes = shown.reduce(
      (n, b) => n + Math.ceil((pictures.get(b)?.bytes.length ?? 0) / 3) * 4,
      0,
    );
    const requestBytes = Math.max(0, bytes - pictureBytes);
    // The plain estimate, not the cautious one of the hold: that would send back requests that fit.
    const tokens = Math.ceil(requestBytes * PLAIN_RATIO) + shown.length * IMAGE_TOKENS;
    if (tokens > entry.contextTokens) {
      const detail = `about ${tokens} tokens do not fit into its window of ${entry.contextTokens}`;
      throw new Passed({ ref, why: 'too_long', detail });
    }
    return { requestBytes, images: shown.length, maxOutputTokens };
  }

  /** What was sent counts in full, unless its cost is known, or its end is free or taken to be. */
  #bill(
    p: EndpointProfile,
    transport: Transport,
    { finish, declined }: { finish: Finish | null; declined: Declined | null },
    { quote, held }: Ticket,
  ): Bill {
    const usage = finish?.usage ?? declined?.usage ?? NOTHING;
    const end = {
      ...{ status: transport.failure?.status ?? null },
      ...(finish?.early === undefined ? {} : { early: finish.early }),
    };
    if (unbilled(this.#o.list, p, end)) return { usage, costMicro: 0, estimated: false };
    // Words that were turned down made no picture. No vendor says that this is free, as with a refusal at the door.
    const isUnread = declined?.refusal.stage === 'prompt' && usage === NOTHING;
    if (assumedFree(end.status) || isUnread)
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
  async *#attempt(
    t: Target,
    job: Job,
    attempt: number,
    { passed, mayRepeat }: { passed: readonly Skipped[]; mayRepeat: boolean },
  ): AsyncGenerator<ModelEvent, Outcome> {
    const { clock, breakers, catalogue } = this.#o;
    const { req, check, signal } = job;
    const { ref, profile, entry } = t;
    const began = clock.now();
    const before = { heard: breakers.heard(profile), denial: catalogue.denial(profile, ref.model) };
    let call: WireCall | null = null;
    let ticket: Ticket | null = null;
    let finish: Finish | null = null;
    let leftAt = began;
    let declined: Declined | null = null;
    const isPicture = req.picture !== undefined;
    const transport: Transport = new Transport({
      ...{ clock, baseUrl: profile.baseUrl, signal },
      ...(isPicture ? { firstByteMs: PICTURE_MS } : {}),
      ...(profile.socket === undefined ? {} : { socket: profile.socket }),
      gate: async (bytes) => {
        const size = this.#size(t, job, bytes, call?.maxOutputTokens ?? 0);
        const cacheTtl = call?.longCache === true ? 'long' : 'short';
        ticket = await this.#desk.take({ target: t, req, attempt, size, cacheTtl });
        // The budget can take longer than everybody who waited for it.
        if (transport.signal.aborted) await settle();
      },
      leaving: () => {
        ticket?.check();
        leftAt = clock.now();
      },
      onHeaders: (h) => {
        if (profile.baseUrl.startsWith('https:'))
          this.#o.dated?.(new URL(profile.baseUrl).hostname, h.get('date'), leftAt);
        const seen = quotaIn(h, clock.now());
        // Pictures have limits of their own, and what is shown is that of the talk.
        if (seen === null || req.aside === true || isPicture) return;
        if (isClaudeProxy(profile)) this.#o.proxyUsage.heard(profile, seen);
        else this.quota.set(profileKey(profile), seen);
      },
    });

    /** Ends the ticket, if there is one. Whoever is first decides with what is known then. */
    const settle = (): Promise<boolean> => {
      const ms = clock.now() - began;
      return (
        ticket?.settle(
          () =>
            transport.sent && ticket !== null
              ? this.#bill(profile, transport, { finish, declined }, ticket)
              : null,
          (bill) => this.#logged({ ref, attempt, ms, status: transport.failure?.status ?? null, bill }),
        ) ?? Promise.resolve(true)
      );
    };

    const watching = new AbortController();
    const gone = new Promise<'gone'>((resolve) => {
      const go = (): void => {
        resolve('gone');
        // Nobody may ever read on, so this does not wait for the reader.
        transport.close();
        void settle();
      };
      if (signal.aborted) go();
      signal.addEventListener('abort', go, { once: true, signal: watching.signal });
    });
    let events: AsyncIterator<WireEvent> | null = null;
    let hadOutput = false;
    /** Held back while the next model could still take over, or while the shape of the answer is not checked. */
    const held: ModelEvent[] = [];
    const shaped = check !== null;
    let answer = '';
    try {
      let failure: Failure | null = null;
      try {
        const ready = await Promise.race([this.#call(t, job, transport), gone]);
        if (ready === 'gone') return { kind: 'gone' };
        call = ready.call;
        const adapter = await this.#o.load(profile.wire, isPicture ? 'pictures' : undefined);
        events = adapter.stream(call)[Symbol.asyncIterator]();
        while (finish === null && failure === null) {
          const next = await Promise.race([events.next(), gone]);
          if (next === 'gone' || signal.aborted) return { kind: 'gone' };
          if (next.done === true) break;
          const e = next.value;
          if (e.type === 'finish') finish = e;
          else if (e.type === 'declined') {
            declined = e;
            const { refusal } = e;
            failure = { code: 'invalid_argument', cools: null, detail: 'it makes no such picture', refusal };
          } else if (e.type === 'failure') failure = classify({ ...e, headers: null }, clock.now());
          else if (e.type === 'state')
            held.push({ type: 'opaque', block: sealState(profile, entry.model, ready.to, e.state) });
          else if (shaped && e.type === 'text') answer += e.text;
          else {
            held.push(e);
            if (!shaped) hadOutput = true;
          }
          if (hadOutput) for (const h of held.splice(0)) yield h;
        }
      } catch (e) {
        if (signal.aborted) return { kind: 'gone' };
        const { refused } = transport;
        // A ticket for a request that did not leave goes back before anything else is asked.
        if (refused !== null && !(await settle())) return { kind: 'unsettled', hadOutput };
        if (refused instanceof Unsettled) return { kind: 'unsettled', hadOutput };
        if (refused instanceof Passed)
          return { kind: refused instanceof Changed ? 'changed' : 'passed', skipped: refused.skipped };
        failure = this.#failureOf(transport, e, profile);
      }
      if (isPicture && failure !== null) failure = ofPicture(failure, transport.failure?.status ?? null);
      failure ??= brokenBy(finish, {
        shaped,
        hadOutput: hadOutput || held.some((h) => h.type === 'tool_call') || answer !== '',
      });
      // What was learned is written down before the reader gets a word of it: it may never read on.
      const isOurs = req.aside !== true;
      if (failure === null) {
        if (isOurs) this.#recovered(profile, ref.model, before);
      } else if (!transport.broken && isOurs) this.#note(profile, ref, failure);
      if (!(await settle())) return { kind: 'unsettled', hadOutput };
      const bill = (ticket as Ticket | null)?.bill ?? null;
      // A connection that broke once says nothing yet about the provider. What cost nothing is asked once more at once;
      // where the provider may have had the request and may bill it, only when the caller wants that.
      const isFree = (bill?.costMicro ?? 0) === 0;
      const repeats = transport.broken && (req.repeatsBroken?.() ?? (mayRepeat && isFree));
      if (failure !== null && transport.broken && !repeats && isOurs) this.#note(profile, ref, failure);
      if (signal.aborted) return { kind: 'gone' };
      if (bill !== null) yield { type: 'usage', ref, ...bill };
      if (failure !== null && repeats) return { kind: 'again' };
      if (failure !== null) return { kind: 'failed', failure, hadOutput, isPaid: !isFree };
      const reason = finish?.reason;
      if (check !== null && reason !== 'tool_calls') {
        const text = unfenced(answer);
        const fault = reason === 'end' ? check(text) : `it ended with ${reason}`;
        if (fault !== null)
          return { kind: 'shape', detail: `the answer has not the shape asked for: ${fault}` };
        held.push({ type: 'text', index: 0, text, done: true });
      }
      yield* held;
      yield {
        ...{ type: 'stop', ref, reason: reason as 'end' | 'tool_calls' | 'length' | 'refused' },
        ...(passed.length === 0 ? {} : { skipped: this.#o.chain.explained(passed) }),
      };
      return { kind: 'done' };
    } finally {
      watching.abort();
      transport.close();
      events?.return?.()?.catch(() => undefined);
      await settle();
    }
  }

  #logged(a: { ref: ModelRef; attempt: number; ms: number; status: number | null; bill: Bill | null }): void {
    const { ref, attempt, ms, status, bill } = a;
    const { provider, profile, model } = ref;
    const { input, cachedRead, cacheWrite, output } = bill?.usage ?? {};
    this.#o.log().info('models.attempt', {
      ...{ provider, profile, model, attempt, ms, status, input, cachedRead, cacheWrite, output },
      ...{ costMicro: bill?.costMicro ?? 0, assumedFreeMicro: bill?.assumedFreeMicro },
    });
  }

  /** A good answer ends what stood against the profile and the model when its request began. */
  #recovered(
    p: Profile,
    model: string,
    before: { heard: ReturnType<Breakers['heard']>; denial: Denial | null },
  ) {
    const { breakers, catalogue, health } = this.#o;
    if (breakers.clear(p, before.heard) || (p.kind === 'endpoint' && p.socket !== undefined))
      health.set(profileKey(p), 'ok', '');
    catalogue.confirm(p, model, before.denial);
  }

  #failureOf(transport: Transport, e: unknown, p: EndpointProfile): Failure {
    if (transport.refused !== null) {
      const { refused } = transport;
      if (!(refused instanceof XinuError)) this.#o.log().error('models.gate', refused);
      const code = refused instanceof XinuError ? refused.code : 'tool_failed';
      const detail = refused instanceof XinuError ? refused.message : 'the cost could not be reserved';
      return { code, cools: null, detail };
    }
    if (transport.timedOut)
      return { code: 'timeout', cools: null, lost: 'silent', detail: 'it stopped answering' };
    if (transport.failure !== null) return classify(transport.failure, this.#o.clock.now());
    if (transport.misplaced !== null) {
      const { code, message } = transport.misplaced;
      return { code, cools: null, detail: message, misplaced: true };
    }
    if (transport.unreachable) {
      this.#o.log().info('models.unreached', { provider: p.provider, code: connectionCode(e) });
      return {
        code: 'provider_capacity',
        cools: 'vendor',
        unreached: true,
        detail: `${p.socket ?? new URL(p.baseUrl).host} cannot be reached`,
      };
    }
    // The message of a library can quote the request, so only the kind and the code are logged.
    const kind = e instanceof Error ? e.name : 'unknown';
    this.#o.log().info('models.stream_error', { provider: p.provider, kind, code: connectionCode(e) });
    return transport.sent
      ? { code: 'provider_error', cools: null, lost: 'broke', detail: 'the stream broke' }
      : { code: 'provider_error', cools: null, detail: 'the request could not be written for it' };
  }

  /** What a failure means for the next requests, from this chain and from others. */
  #note(p: Profile, ref: ModelRef, f: Failure): void {
    const { breakers, health, catalogue, chain } = this.#o;
    if (f.code === 'provider_auth') chain.signInLost(p, f.detail);
    if (f.code === 'provider_quota') {
      breakers.trip(p, 'quota', 'quota', f.until);
      health.set(profileKey(p), 'quota', `The credit or quota of this profile is used up (${f.detail}).`);
    } else if (f.cools !== null) {
      breakers.trip(p, f.cools === 'vendor' ? 'vendor' : 'limit', f.code, f.until, f.unreached);
    }
    if (f.modelMissing === true) catalogue.deny(p, ref.model);
    if (f.misplaced === true) health.set(profileKey(p), 'misconfigured', `${f.detail}.`);
    if (f.nothingThere === true)
      health.set(profileKey(p), 'misconfigured', `There is nothing at its address (${f.detail}).`);
  }
}

/** Whether this wire has a longer life of the cache to ask for: OpenAI for all, Anthropic at the marks. */
const livesLong = (wire: Wire, m: ReturnType<typeof placeMarks>): boolean =>
  wire === 'openai' || (wire === 'anthropic' && [...m.system, ...m.messages].some((x) => x.mark));

/**
 * What a failure says of a key when a picture was asked for. A vendor can keep its pictures from a key that is good for
 * everything else, and counts them on their own: neither may stop the talk.
 */
function ofPicture(f: Failure, status: number | null): Failure {
  if (status === 403)
    return {
      code: 'provider_error',
      cools: null,
      detail: 'it makes no pictures for this key yet (status 403)',
    };
  if (f.code === 'provider_quota') return f;
  const own: Failure = { ...f, cools: null };
  delete own.nothingThere;
  return own;
}

/** An end that is no answer: the stream broke, or reasoning is seen to have used up the room. */
function brokenBy(f: Finish | null, o: { shaped: boolean; hadOutput: boolean }): Failure | null {
  const broken = (detail: string): Failure => ({ code: 'provider_error', cools: null, detail });
  if (f === null || f.reason === 'broken')
    return { ...broken('the stream ended before the answer did'), lost: 'broke' };
  if (f.reason === 'bad_shape' && !o.shaped) return broken('it could not keep to the shape of a tool');
  if (f.reason === 'length' && !o.hadOutput && f.reasoned === true)
    return broken('reasoning used up the output limit, so there is no answer');
  return null;
}
