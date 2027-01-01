import { createHash } from 'node:crypto';
import type { Json, JsonObject } from '@xinu/proto';
import type { Clock } from '../../../src/ports.ts';

export interface ScriptModel {
  provider: string;
  model: string;
  contextTokens: number;
  maxOutputTokens?: number;
  capabilities: ('images' | 'cache' | 'native_search' | 'reasoning')[];
  efforts?: string[];
  tokensPerByte?: number;
  /** Refuses a history whose part before a piece of state was edited (rule 27, row 1). */
  bindsHistory?: boolean;
  cacheMinTokens?: number;
  /** What a compatible catalogue says it costs. */
  pricing?: JsonObject;
}
export type UsageNumbers = { input: number; cachedRead?: number; cacheWrite?: number; output: number };
export interface ScriptError {
  code:
    | 'provider_capacity'
    | 'provider_quota'
    | 'provider_auth'
    | 'provider_error'
    | 'context_too_long'
    | 'invalid_argument'
    | 'model_missing';
  /** In place of the usual one for the code. */
  status?: number;
  /** In place of the vendor's usual words. */
  message?: string;
  retryAfterMs?: number;
}
export type ScriptEvent =
  | { text: string; chunks?: number }
  /** Reasoning, with the state that binds it to what came before. */
  | { think: string }
  | { tool_call: { name: string; args: Json; noId?: boolean } }
  | { raw_tool_call: { name: string; args: string } }
  | { stall_ms: number }
  /** Frames of the wire format, sent as they are; the answer then ends without one of ours. */
  | { raw: Json[] }
  | { cut: true }
  /** The connection breaks before a byte of the answer: reset, or closed. */
  | { breaks: 'reset' | 'closed' }
  | { error: ScriptError }
  | { usage: 'auto' | 'omit' | UsageNumbers }
  | { stop: 'end' | 'tool_calls' | 'length' | 'refused' | 'bad_shape' };
export interface Turn {
  expect?: {
    provider?: string;
    model?: string;
    lastTextIncludes?: string;
    tools?: string[];
    effort?: string;
  };
  events: ScriptEvent[];
}
export interface Script {
  models: ScriptModel[];
  turns: Turn[];
  /** Answers by what is asked, for requests whose order a test does not fix. Without an answer the next of `turns` is played. */
  answer?: (seen: Seen) => Turn | undefined;
  /**
   * The script answers also when the daemon asks whether an answer turned the order down. Without it that question is
   * no request of the test: each answer did what was asked.
   */
  judge?: true;
  /** What a model finds on the page after a form was sent. Without it: that the site has it, as code has read there. */
  page?: 'received' | 'not_received' | 'unclear' | 'nonsense';
  /** What a model says of a message for a support chat. Without it: that it holds nothing new, and nobody asks who writes. */
  chat?: (seen: Seen) => string;
  /** The script answers also what the finders ask about new mail. Without it nothing is said of any mail. */
  sorts?: true;
}

/** For a test in which nothing that the owner says is worth keeping: answers the reading of memory, and no other request. */
export const nothingToKeep = (seen: Seen): Turn | undefined =>
  seen.blocks.some((b) => b.text?.includes('<owner_said>') === true)
    ? { events: [{ text: '{"items":[]}' }, { stop: 'end' }] }
    : undefined;

/** All that one request gave to a model: tools, system text and the talk. */
export const allOf = (seen: Seen): string =>
  [...seen.head.map((h) => h.body), ...seen.blocks.flatMap((b) => [b.body, b.text ?? ''])].join('\n');

/** Whether the finders ask which of the things that code has found in new mail are there. */
export const isSorting = (seen: Seen): boolean =>
  seen.blocks.some((b) => b.text?.includes('</mails>') === true);
const UNSORTED: Turn = { events: [{ text: '{"items":[]}' }, { stop: 'end' }] };

/** Whether the daemon asks what an answer is that may turn the order down (R-547), and what a model says to it. */
export const isJudge = (seen: Seen): boolean =>
  seen.blocks.some((b) => b.text?.includes('</answer>') === true);
export const judgedAs = (answer: 'declined' | 'harm' | 'missing' | 'rule' | 'failed' | 'done'): Turn => {
  const said = answer === 'harm' ? { order: 'harm', answer: 'declined' } : { order: 'fine', answer };
  return { events: [{ text: JSON.stringify(said) }, { stop: 'end' }] };
};

/** Whether the daemon asks what the page after a form says. It asks only where code has found a receipt. */
export const isPageRead = (seen: Seen): boolean =>
  seen.blocks.some((b) => b.text?.includes('</page_after>') === true);

/** Whether the daemon asks what a message for a support chat says, before it is sent. */
export const isChatRead = (seen: Seen): boolean =>
  seen.blocks.some((b) => b.text?.includes('</chat_message>') === true);

/** One request, in whichever format it came. A body never holds the marks. */
export interface Seen {
  provider: string;
  model: string;
  key: string | null;
  /** Tools, then system text. */
  head: { body: string; mark: boolean }[];
  blocks: {
    role: 'user' | 'assistant';
    type: string;
    body: string;
    mark: boolean;
    text?: string;
    state?: string;
  }[];
  tools: string[];
  effort: string | null;
  schema: Json | null;
  maxOutput: number;
  /** Marks decide what is cached; without them the provider caches by itself. */
  explicit: boolean;
  /** Tokens written to the cache are told apart from fresh ones. */
  tellsWrites: boolean;
}
export type Beat =
  | { type: 'text'; index: number; chunks: string[] }
  | { type: 'think'; text: string; state: string }
  | { type: 'call'; id: string | null; name: string; args: string }
  | { type: 'stall'; ms: number }
  | { type: 'raw'; frames: Json[] }
  | { type: 'cut' }
  | { type: 'breaks'; how: 'reset' | 'closed' }
  | { type: 'error'; error: ScriptError; begun: boolean }
  | {
      type: 'end';
      reason: 'end' | 'tool_calls' | 'length' | 'refused' | 'bad_shape';
      usage: Required<UsageNumbers> | null;
    };

const LIFE_MS = 5 * 60_000;
const digest = (s: string): string => createHash('sha256').update(s).digest('hex').slice(0, 24);

/** Plays a script, whatever the wire: one turn for each model request. */
export class ScriptedProvider {
  readonly script: Script;
  readonly seen: Seen[] = [];
  /** Also includes implicit judgement requests, which consume no scripted turn. */
  readonly metered: { seen: Seen; usage: Required<UsageNumbers> }[] = [];
  readonly faults: string[] = [];
  /** What each answer said it used. */
  readonly used: Required<UsageNumbers>[] = [];
  readonly #clock: Clock;
  readonly #cache = new Map<string, { tokens: number; until: number }>();
  /** Requests so far, and how many of `turns` were played. */
  #n = 0;
  #played = 0;

  constructor(script: Script, clock: Clock) {
    this.script = script;
    this.#clock = clock;
  }

  add(...turns: Turn[]): void {
    this.script.turns.push(...turns);
  }

  /** What was prepared and not asked for: code has ended the run by itself. */
  drop(): void {
    this.script.turns.splice(this.#played);
  }

  get left(): number {
    return this.script.turns.length - this.#played;
  }

  /** Throws when a request did not fit its turn, or a turn was not played. */
  check(): void {
    if (this.faults.length > 0) throw new Error(this.faults.join('\n'));
    if (this.left > 0) throw new Error(`${this.left} turns of the script were not played`);
  }

  #fault(what: string): never {
    this.faults.push(what);
    throw new Error(what);
  }

  modelOf(seen: Pick<Seen, 'provider' | 'model'>): ScriptModel | undefined {
    return this.script.models.find((m) => m.provider === seen.provider && m.model === seen.model);
  }

  /** Takes the next turn for this request. */
  play(seen: Seen): Beat[] {
    const known = this.modelOf(seen);
    if (this.script.judge !== true && isJudge(seen) && known !== undefined)
      return this.#beats(0, judgedAs('done'), seen, known);
    if (isPageRead(seen) && known !== undefined) {
      const text = JSON.stringify({ page: this.script.page ?? 'received' });
      return this.#beats(0, { events: [{ text }, { stop: 'end' }] }, seen, known);
    }
    if (isChatRead(seen) && known !== undefined) {
      const text = this.script.chat?.(seen) ?? '{"message":"fine","asked":false}';
      return this.#beats(0, { events: [{ text }, { stop: 'end' }] }, seen, known);
    }
    if (this.script.sorts !== true && isSorting(seen) && known !== undefined)
      return this.#beats(0, UNSORTED, seen, known);
    this.seen.push(seen);
    const n = ++this.#n;
    const turn = this.script.answer?.(seen) ?? this.#next();
    if (turn === undefined) return this.#fault(`turn ${n}: the script has no such turn`);
    const model = this.modelOf(seen);
    if (model === undefined) return this.#fault(`turn ${n}: no model ${seen.model} at ${seen.provider}`);
    this.#expect(n, turn, seen);
    if (model.bindsHistory === true && !this.#bound(seen))
      return [{ type: 'error', error: { code: 'invalid_argument' }, begun: false }];
    return this.#beats(n, turn, seen, model);
  }

  /** A request that finds no turn uses up none, so one that is added later is still played. */
  #next(): Turn | undefined {
    const turn = this.script.turns[this.#played];
    if (turn !== undefined) this.#played += 1;
    return turn;
  }

  #expect(n: number, { expect }: Turn, seen: Seen): void {
    if (expect === undefined) return;
    const last = seen.blocks.findLast((b) => b.role === 'user' && b.text !== undefined)?.text ?? '';
    const wrong = (what: string, got: string): void => {
      this.#fault(`turn ${n}: expected ${what}, got ${got}`);
    };
    if (expect.provider !== undefined && expect.provider !== seen.provider)
      wrong(expect.provider, seen.provider);
    if (expect.model !== undefined && expect.model !== seen.model) wrong(expect.model, seen.model);
    if (expect.effort !== undefined && expect.effort !== seen.effort)
      wrong(expect.effort, String(seen.effort));
    if (expect.lastTextIncludes !== undefined && !last.includes(expect.lastTextIncludes))
      wrong(`a last text with "${expect.lastTextIncludes}"`, last);
    if (expect.tools !== undefined && expect.tools.join() !== seen.tools.join())
      wrong(`the tools ${expect.tools.join()}`, seen.tools.join());
  }

  #before(seen: Seen, blocks: Seen['blocks']): string {
    return digest(
      JSON.stringify([seen.head.map((h) => h.body), blocks.map((b) => [b.role, b.type, b.body])]),
    );
  }

  /** A state holds a digest of all that came before the answer it stands in. */
  #bound(seen: Seen): boolean {
    return seen.blocks.every((b, i) => {
      if (b.state === undefined) return true;
      const start = seen.blocks.slice(0, i).findLastIndex((x) => x.role === 'user') + 1;
      return b.state.split('.')[1] === this.#before(seen, seen.blocks.slice(0, start));
    });
  }

  #beats(n: number, turn: Turn, seen: Seen, model: ScriptModel): Beat[] {
    const beats: Beat[] = [];
    let texts = 0;
    let calls = 0;
    let written = 0;
    let usage: 'auto' | 'omit' | UsageNumbers = 'auto';
    for (const e of turn.events) {
      if ('text' in e) {
        const size = Math.ceil(e.text.length / (e.chunks ?? 1)) || 1;
        const chunks = e.text.match(new RegExp(`[^]{1,${size}}`, 'gu')) ?? [];
        beats.push({ type: 'text', index: texts++, chunks });
        written += Buffer.byteLength(e.text);
      } else if ('think' in e) {
        beats.push({ type: 'think', text: e.think, state: `state${n}.${this.#before(seen, seen.blocks)}` });
        written += Buffer.byteLength(e.think);
      } else if ('tool_call' in e || 'raw_tool_call' in e) {
        const args = 'tool_call' in e ? JSON.stringify(e.tool_call.args) : e.raw_tool_call.args;
        const { name } = 'tool_call' in e ? e.tool_call : e.raw_tool_call;
        const noId = 'tool_call' in e && e.tool_call.noId === true;
        beats.push({ type: 'call', id: noId ? null : `id_${n}_${calls++}`, name, args });
        written += Buffer.byteLength(args);
      } else if ('stall_ms' in e) beats.push({ type: 'stall', ms: e.stall_ms });
      else if ('raw' in e) beats.push({ type: 'raw', frames: e.raw });
      else if ('cut' in e) beats.push({ type: 'cut' });
      else if ('breaks' in e) beats.push({ type: 'breaks', how: e.breaks });
      else if ('error' in e)
        beats.push({ type: 'error', error: e.error, begun: beats.some((b) => b.type !== 'stall') });
      else if ('usage' in e) usage = e.usage;
      else {
        const output = Math.ceil(written * (model.tokensPerByte ?? 0.25));
        const said =
          usage === 'omit' ? null : usage === 'auto' ? this.#count(seen, model, output) : full(usage);
        if (said !== null) {
          this.used.push(said);
          this.metered.push({ seen, usage: said });
        }
        beats.push({ type: 'end', reason: e.stop, usage: said });
      }
    }
    return beats;
  }

  /** One token for 4 bytes, with a cache that lives for five minutes and is renewed by each read. */
  #count(seen: Seen, model: ScriptModel, output: number): Required<UsageNumbers> {
    const now = this.#clock.now();
    const pieces = [
      ...seen.head,
      ...seen.blocks.map((b) => ({ body: `${b.role}:${b.type}:${b.body}`, mark: b.mark })),
    ];
    const tokens = (bytes: number): number => Math.ceil(bytes * (model.tokensPerByte ?? 0.25));
    const keys: { key: string; tokens: number }[] = [];
    const hash = createHash('sha256').update(JSON.stringify([seen.provider, seen.model, seen.key]));
    let bytes = 0;
    for (const p of pieces) {
      hash.update(JSON.stringify(p.body));
      bytes += Buffer.byteLength(p.body);
      if (!seen.explicit || p.mark) keys.push({ key: hash.copy().digest('hex'), tokens: tokens(bytes) });
    }
    const total = tokens(bytes);
    const usable = model.capabilities.includes('cache')
      ? keys.filter((k) => k.tokens >= (model.cacheMinTokens ?? 0))
      : [];
    const hit = usable.findLast((k) => (this.#cache.get(k.key)?.until ?? 0) > now);
    const end = usable.at(-1);
    for (const k of usable) {
      const there = this.#cache.get(k.key);
      if (k === end || k === hit || (there !== undefined && there.until > now))
        this.#cache.set(k.key, { tokens: k.tokens, until: now + LIFE_MS });
    }
    const cachedRead = hit?.tokens ?? 0;
    const cacheWrite = end === undefined ? 0 : end.tokens - cachedRead;
    return seen.tellsWrites
      ? { input: total - cachedRead - cacheWrite, cachedRead, cacheWrite, output }
      : { input: total - cachedRead, cachedRead, cacheWrite: 0, output };
  }
}

const full = (u: UsageNumbers): Required<UsageNumbers> => ({ cachedRead: 0, cacheWrite: 0, ...u });
