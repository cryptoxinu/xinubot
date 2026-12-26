import assert from 'node:assert/strict';
import type {
  CanonicalMessage,
  Capability,
  ContentBlock,
  Effort,
  ModelEvent,
  ModelInfo,
  ModelRef,
  ModelRequest,
  ToolSchema,
} from '../../../daemon/src/models/types.ts';
import { XinuError } from '../../../daemon/src/errors.ts';
import type { Turn } from '../../../daemon/test/support/scripted-provider/script.ts';
import type { LiveLab } from './lab.ts';
import { numberPicture } from './picture.ts';

/** Nothing was learned: no request left, or an outage, a limit or silence came in place of an answer. */
export class Incomplete extends XinuError {
  constructor(what: string) {
    super('provider_error', what);
  }
}

export interface Case {
  id: string;
  what: string;
  /** `baseline` must pass everywhere; `optional` where the model has what it needs; `study` only records. */
  kind: 'baseline' | 'optional' | 'study';
  needs?: Capability;
  /** It reads what is there already and sends nothing to a model. */
  offline?: true;
  /** It has no meaning at a server that takes no key. */
  withKey?: true;
  /** Also run on the middle and the strongest model. */
  short?: true;
  /** What the scripted provider answers when the case runs against it. */
  fake(m: ModelInfo): Turn[];
  /** Whether what was recorded shows all that the case is for. It is asked again when a release is decided. */
  shown?(x: { seen?: Record<string, string | number>; sent: number }, m: Pick<ModelInfo, 'efforts'>): boolean;
  /** Throws when it fails. What it returns is recorded: numbers, codes and short words, never an answer. */
  run(c: Try): Promise<Record<string, string | number> | void>;
}
export interface Try {
  lab: LiveLab;
  model: ModelInfo;
  ref: ModelRef;
}

const LOOKUP: ToolSchema = {
  ...{ name: 'lookup', description: 'Gives the code that belongs to a key.' },
  parameters: {
    ...{ type: 'object', additionalProperties: false, required: ['key'] },
    properties: { key: { type: 'string', description: 'The key' } },
  },
};
const SAVE: ToolSchema = {
  ...{ name: 'save', description: 'Saves a text.' },
  parameters: {
    ...{ type: 'object', additionalProperties: false, required: ['text'] },
    properties: { text: { type: 'string', description: 'The whole text' } },
  },
};
const STEP: ToolSchema = {
  ...{ name: 'step', description: 'Does one step and says what to do next.' },
  parameters: {
    ...{ type: 'object', additionalProperties: false, required: ['n'] },
    properties: { n: { type: 'integer', description: 'The number of the step' } },
  },
};

export const said = (text: string): CanonicalMessage => ({ role: 'user', content: [{ type: 'text', text }] });
const result = (callId: string, text: string): ContentBlock => ({
  ...{ type: 'tool_result', callId, content: [{ type: 'text', text }], isError: false },
});
export const textOf = (events: ModelEvent[]): string =>
  events.flatMap((e) => (e.type === 'text' ? [e.text] : [])).join('');
type Call = Extract<ModelEvent, { type: 'tool_call' }>;
const callsIn = (events: ModelEvent[]): Call[] => events.filter((e) => e.type === 'tool_call');
export const codeOf = (events: ModelEvent[]): string => {
  const last = events.at(-1);
  return last?.type === 'error' ? last.code : last?.type === 'stop' ? last.reason : 'nothing';
};

/** What the harness keeps of an answer. */
export function kept(events: ModelEvent[]): CanonicalMessage {
  const content: ContentBlock[] = [];
  const texts = new Map<number, { type: 'text'; text: string }>();
  for (const e of events) {
    if (e.type === 'opaque') content.push(e.block);
    else if (e.type === 'tool_call')
      content.push({ type: 'tool_call', id: e.id, name: e.name, args: e.args });
    else if (e.type === 'text') {
      const before = texts.get(e.index);
      if (before !== undefined) before.text += e.text;
      else {
        const block = { type: 'text' as const, text: e.text };
        texts.set(e.index, block);
        content.push(block);
      }
    }
  }
  return { role: 'assistant', content };
}

export async function collect(c: Try, r: Partial<ModelRequest>, signal?: AbortSignal): Promise<ModelEvent[]> {
  const events: ModelEvent[] = [];
  const began = performance.now();
  let first = false;
  for await (const e of c.lab.stream({ chain: [c.ref], ...r }, signal)) {
    if (!first && e.type === 'text') {
      first = true;
      c.lab.measured.firstTextMs.push(performance.now() - began);
    }
    events.push(e);
  }
  return events;
}
/** The provider was not there to be judged. */
const AWAY: readonly string[] = ['provider_capacity', 'provider_quota', 'timeout'];
/** The same, for a request that must be accepted. */
async function ask(c: Try, r: Partial<ModelRequest>): Promise<ModelEvent[]> {
  const events = await collect(c, r);
  const last = events.at(-1);
  if (last?.type === 'error') {
    if (AWAY.includes(last.code)) throw new Incomplete(`${last.code}: ${last.detail}`);
    assert.fail(`${last.code}: ${last.detail}`);
  }
  assert.equal(last?.type, 'stop');
  return events;
}

const [ACCEPTED, REFUSED, NO_STATE] = ['accepted', 'refused', 'there was none'];
const NO_ROOM = /reasoning used up the output limit/;
/** The same, for a request whose end is a finding. Throws `Incomplete` when it did not leave. */
async function probe(c: Try, r: Partial<ModelRequest>): Promise<ModelEvent[]> {
  const before = c.lab.sent;
  const events = await collect(c, r);
  if (c.lab.sent === before) throw new Incomplete(`no request was sent: ${codeOf(events)}`);
  return events;
}
const hasWords = (events: ModelEvent[]): boolean => textOf(events).trim() !== '';
/** Whether a history was taken or refused. An answer with nothing in it, an outage and a limit tell neither. */
async function taken(c: Try, r: Partial<ModelRequest>): Promise<string> {
  const events = await probe(c, r);
  if (codeOf(events) === 'invalid_argument') return REFUSED;
  if (events.at(-1)?.type === 'stop' && (hasWords(events) || callsIn(events).length > 0)) return ACCEPTED;
  throw new Incomplete(`a request ended with ${codeOf(events)} and no answer`);
}
/** How an answer ended and what it cost. */
function measured(events: ModelEvent[], ends: readonly string[]): string {
  const last = events.at(-1);
  const noRoom = last?.type === 'error' && NO_ROOM.test(last.detail);
  const end = noRoom ? 'no room' : codeOf(events);
  const output = events.find((e) => e.type === 'usage')?.usage.output ?? 0;
  if (!ends.includes(end) || output === 0 || (end === 'end' && !hasWords(events)))
    throw new Incomplete(`a request ended with ${end} and ${output} output tokens`);
  return `${end}, ${output} output tokens`;
}
const LEVEL = /^end, [1-9]\d* output tokens$/;
const TIGHT = /^(end|length|no room), [1-9]\d* output tokens$/;

/** `steps` answers with one tool call each, then an answer in words. Gives everything that was said. */
async function walk(c: Try, steps: number, r: Partial<ModelRequest>): Promise<CanonicalMessage[]> {
  const messages = [
    said(
      `Call the tool step with n = 1 and do what it tells you, one call at a time, until it says you are done.`,
    ),
  ];
  for (let n = 1; n <= steps; n++) {
    const events = await ask(c, { ...r, tools: [STEP], messages });
    const call = callsIn(events)[0];
    assert.ok(call !== undefined, `step ${n} made no call`);
    assert.deepEqual(call.args, { n });
    const next =
      n < steps ? `Now call step with n = ${n + 1}.` : 'You are done. Answer with the word finished.';
    messages.push(kept(events), { role: 'user', content: [result(call.id, next)] });
  }
  const end = await ask(c, { ...r, tools: [STEP], messages });
  assert.match(textOf(end), /finished/i);
  messages.push(kept(end));
  return messages;
}
const walked = (steps: number, think = false): Turn[] => [
  ...Array.from({ length: steps }, (_, i): Turn => {
    const call = { tool_call: { name: 'step', args: { n: i + 1 } } };
    return { events: [...(think ? [{ think: 'so' }] : []), call, { stop: 'tool_calls' }] };
  }),
  { events: [{ text: 'finished' }, { stop: 'end' }] },
];
const words = (text: string, chunks = 3): Turn => ({ events: [{ text, chunks }, { stop: 'end' }] });
const called = (...calls: { name: string; args: Record<string, string> }[]): Turn => ({
  events: [...calls.map((tool_call) => ({ tool_call })), { stop: 'tool_calls' }],
});
const withoutState = (m: CanonicalMessage): CanonicalMessage => ({
  ...m,
  content: m.content.filter((b) => b.type !== 'provider_state'),
});
const hasState = (m: CanonicalMessage): boolean => m.content.some((b) => b.type === 'provider_state');

export const CASES: readonly Case[] = [
  {
    ...{ id: 'B01', what: 'text comes in pieces', kind: 'baseline', short: true },
    fake: () => [words('one two three')],
    async run(c) {
      const before = c.lab.sent;
      const events = await ask(c, { messages: [said('Write the numbers from one to thirty in words.')] });
      assert.ok(events.filter((e) => e.type === 'text' && !e.done).length >= 2, 'fewer than two pieces');
      assert.equal(codeOf(events), 'end');
      assert.equal(c.lab.sent - before, 1, 'more than one request');
    },
  },
  {
    ...{ id: 'B02', what: 'one tool call and its result', kind: 'baseline', short: true },
    fake: () => [called({ name: 'lookup', args: { key: 'alpha' } }), words('It is 7311')],
    async run(c) {
      const messages = [said('Use the tool lookup for the key alpha, then tell me its code.')];
      const events = await ask(c, { tools: [LOOKUP], messages });
      const [call, ...more] = callsIn(events);
      assert.ok(call !== undefined && more.length === 0, `${more.length + (call ? 1 : 0)} calls`);
      assert.deepEqual([call.name, call.args], ['lookup', { key: 'alpha' }]);
      messages.push(kept(events), { role: 'user', content: [result(call.id, 'The code is 7311.')] });
      assert.match(textOf(await ask(c, { tools: [LOOKUP], messages })), /\b7311\b/);
    },
  },
  {
    ...{ id: 'B03', what: 'two calls in one answer, results in the other order', kind: 'baseline' },
    fake: () => [
      called({ name: 'lookup', args: { key: 'alpha' } }, { name: 'lookup', args: { key: 'beta' } }),
      words('alpha=7311 beta=4502'),
    ],
    async run(c) {
      const messages = [
        said(
          'Look up the keys alpha and beta. Make both calls at once, in the same answer. ' +
            'Then answer in the form alpha=<code> beta=<code>.',
        ),
      ];
      const events = await ask(c, { tools: [LOOKUP], messages });
      const calls = callsIn(events);
      assert.equal(calls.length, 2, `${calls.length} calls in one answer`);
      assert.notEqual(calls[0]?.id, calls[1]?.id);
      const code = (call: Call): string =>
        (call.args as { key?: string }).key === 'alpha' ? 'The code is 7311.' : 'The code is 4502.';
      messages.push(kept(events));
      for (const call of calls.toReversed())
        messages.push({ role: 'user', content: [result(call.id, code(call))] });
      const answer = textOf(await ask(c, { tools: [LOOKUP], messages }));
      assert.match(answer, /alpha\W*7311\b/i);
      assert.match(answer, /beta\W*4502\b/i);
    },
  },
  {
    ...{ id: 'B04', what: 'a long argument arrives whole, once', kind: 'baseline' },
    fake: () => [called({ name: 'save', args: { text: 'marigold '.repeat(40) } })],
    async run(c) {
      const text =
        'Call the tool save with a text that is the word marigold forty times, with spaces between.';
      const calls = callsIn(await ask(c, { tools: [SAVE], messages: [said(text)] }));
      assert.equal(calls.length, 1);
      const saved = (calls[0]?.args as { text?: unknown }).text;
      assert.ok(typeof saved === 'string' && saved.split('marigold').length > 20, 'the text is not whole');
    },
  },
  {
    ...{ id: 'B05', what: 'an interruption ends at once', kind: 'baseline', short: true },
    fake: () => [words('one two three four five six seven', 7), words('ready')],
    async run(c) {
      const stop = new AbortController();
      const messages = [said('Write the numbers from one to two hundred in words.')];
      let texts = 0;
      let at = 0;
      for await (const e of c.lab.stream({ chain: [c.ref], messages }, stop.signal)) {
        assert.equal(at, 0, 'an event came after the interruption');
        if (e.type === 'error') assert.fail(`${e.code}: ${e.detail}`);
        if (e.type === 'text' && ++texts === 3) {
          at = performance.now();
          stop.abort();
        }
      }
      assert.ok(at > 0, 'fewer than three pieces');
      const ms = performance.now() - at;
      c.lab.measured.abortMs.push(ms);
      assert.ok(ms < 1_000, `it took ${Math.round(ms)} ms`);
      await ask(c, { messages: [said('Answer with the word ready.')] });
    },
  },
  {
    ...{ id: 'B07', what: 'usage is stated and counts no token twice', kind: 'baseline', short: true },
    fake: () => [words('ready')],
    async run(c) {
      // English of known size: about one token for 4 to 5 bytes, so twice that is a token counted twice.
      const text = 'The quick brown fox jumps over the lazy dog near the old stone bridge. '.repeat(100);
      const messages = [said(`${text}\nAnswer with the word ready.`)];
      const usage = (await ask(c, { messages })).find((e) => e.type === 'usage');
      const { input = 0, cachedRead = 0, cacheWrite = 0, output = 0 } = usage?.usage ?? {};
      const all = input + cachedRead + cacheWrite;
      assert.ok(all > 0, 'no usage was stated');
      const ratio = all / Buffer.byteLength(text);
      assert.ok(ratio > 0.1 && ratio < 0.4, `${all} tokens for ${Buffer.byteLength(text)} bytes`);
      assert.ok(output > 0, 'no output tokens');
      return { tokensPerByte: Number(ratio.toFixed(3)), output };
    },
  },
  {
    ...{ id: 'B08', what: 'a key that nobody gave out is refused as such', kind: 'baseline', withKey: true },
    fake: () => [{ events: [{ error: { code: 'provider_auth' } }] }],
    async run(c) {
      const events = await collect(c, { chain: [c.lab.strange(c.model.model)], messages: [said('Hello')] });
      assert.equal(codeOf(events), 'provider_auth');
    },
  },
  {
    ...{
      id: 'B10',
      what: 'the catalogue names the model, its limits and its price',
      kind: 'baseline',
      offline: true,
    },
    fake: () => [],
    async run(c) {
      const all = await c.lab.host.port('modelClient').catalogue();
      const found = all.find((m) => m.model === c.model.model);
      assert.ok(found?.priced === true && found.contextTokens > 0 && found.maxOutputTokens > 0);
      const states = c.lab.host
        .port('modelControl')
        .health()
        .filter((s) => s.component.includes(c.lab.profile));
      assert.deepEqual(
        states.filter((s) => s.state === 'unverified' || s.state === 'sign_in_lost').map((s) => s.state),
        [],
      );
      return { models: all.length };
    },
  },
  {
    ...{ id: 'H01', what: 'six turns that only grow', kind: 'baseline', short: true },
    fake: () => walked(5),
    async run(c) {
      const messages = await walk(c, 5, {});
      return { states: messages.filter(hasState).length };
    },
  },
  {
    ...{ id: 'H03', what: 'a history rebuilt without any state', kind: 'baseline' },
    fake: () => [words('green')],
    async run(c) {
      const id = 'call_1_0';
      const messages: CanonicalMessage[] = [
        said('Earlier: the owner chose the colour green for the door. Look up the key alpha.'),
        { role: 'assistant', content: [{ type: 'tool_call', id, name: 'lookup', args: { key: 'alpha' } }] },
        { role: 'user', content: [result(id, 'The code is 7311.')] },
        { role: 'assistant', content: [{ type: 'text', text: 'The code is 7311.' }] },
        said('Which colour did the owner choose for the door? Answer with one word.'),
      ];
      assert.match(textOf(await ask(c, { tools: [LOOKUP], messages })), /green/i);
    },
  },
  {
    ...{ id: 'S01', what: 'an answer of a given shape', kind: 'baseline' },
    fake: () => [words('{"city":"Oslo","letters":4}')],
    async run(c) {
      const output = {
        ...{ type: 'object', additionalProperties: false, required: ['city', 'letters'] },
        properties: { city: { type: 'string' }, letters: { type: 'integer' } },
      };
      const text = 'Give the capital of Norway and the number of its letters.';
      const before = c.lab.sent;
      const answer = JSON.parse(textOf(await ask(c, { messages: [said(text)], output }))) as unknown;
      assert.deepEqual(answer, { city: 'Oslo', letters: 4 });
      return { requests: c.lab.sent - before };
    },
  },
  {
    ...{ id: 'O01', what: 'reads a number in a picture', kind: 'optional', needs: 'images' },
    fake: () => [words('417')],
    async run(c) {
      const blob = await c.lab.picture(numberPicture('417'));
      const text = 'Which number is in the picture? Answer with its digits alone.';
      const image: ContentBlock = { type: 'image', blob, mediaType: 'image/png' };
      const seen = await ask(c, { messages: [{ role: 'user', content: [image, ...said(text).content] }] });
      assert.match(textOf(seen), /\b417\b/);
      const usage = seen.find((e) => e.type === 'usage')?.usage;
      // All of the input but some 40 tokens is the picture.
      return { inputTokens: usage === undefined ? 0 : usage.input + usage.cachedRead + usage.cacheWrite };
    },
  },
  {
    ...{ id: 'O04', what: 'five steps with reasoning and its state', kind: 'optional', short: true },
    needs: 'reasoning',
    fake: () => walked(5, true),
    async run(c) {
      const effort = c.model.efforts.includes('low') ? 'low' : c.model.efforts[0];
      const messages = await walk(c, 5, {
        maxOutputTokens: 4_000,
        ...(effort === undefined ? {} : { effort }),
      });
      return { states: messages.filter(hasState).length };
    },
  },
  {
    ...{ id: 'H02', what: 'a changed history, then one state taken out', kind: 'study' },
    fake: () => [...walked(3, true), words('x'), words('x'), words('x')],
    shown({ seen = {}, sent }) {
      const either = (v: unknown): boolean => v === ACCEPTED || v === REFUSED;
      const { states, unchanged, afterEdit, withoutOneState } = seen;
      const some = Number(states) > 0;
      const without = some ? either(withoutOneState) : states === 0 && withoutOneState === NO_STATE;
      return unchanged === ACCEPTED && either(afterEdit) && without && sent >= (some ? 7 : 6);
    },
    async run(c) {
      const effort: Effort | undefined = c.model.efforts.find((e) => e !== 'minimal');
      const more = {
        ...{ tools: [STEP], maxOutputTokens: 4_000 },
        ...(effort === undefined ? {} : { effort }),
      };
      const messages = await walk(c, 3, more);
      const states = messages.filter(hasState).length;
      const end = said('Answer with the word ready.');
      // The history as it was: only when this is taken does a refusal of the next two speak of what was changed.
      const unchanged = await taken(c, { ...more, messages: [...messages, end] });
      if (unchanged !== ACCEPTED) throw new Incomplete('the history was refused before it was changed');
      const edited = [
        said('Call the tool step with n = 1, then do what it tells you until it says you are done.'),
        ...messages.slice(1),
        end,
      ];
      const afterEdit = await taken(c, { ...more, messages: edited });
      const at = messages.findIndex(hasState);
      const thinner = [...messages.map((m, i) => (i === at ? withoutState(m) : m)), end];
      const withoutOneState = at < 0 ? NO_STATE : await taken(c, { ...more, messages: thinner });
      return { states, unchanged, afterEdit, withoutOneState };
    },
  },
  {
    ...{
      id: 'K02',
      what: 'each level of effort, a change of level, a tight limit',
      kind: 'study',
      short: true,
    },
    needs: 'reasoning',
    fake: (m) => [...m.efforts, 1, 2, 3].map(() => words('391')),
    shown({ seen = {}, sent }, { efforts }) {
      const levels = [...efforts, 'changed'].every((k) => LEVEL.test(String(seen[k])));
      return (
        efforts.length > 0 && levels && TIGHT.test(String(seen['limit200'])) && sent >= efforts.length + 3
      );
    },
    async run(c) {
      const seen: Record<string, string | number> = {};
      const messages = [said('What is 17 times 23? Answer with the number alone.')];
      const roomy = { maxOutputTokens: 4_000 };
      for (const effort of c.model.efforts)
        seen[effort] = measured(await probe(c, { messages, effort, ...roomy }), ['end']);
      const [low, high] = [c.model.efforts[0], c.model.efforts.at(-1)];
      if (low === undefined || high === undefined) throw new Incomplete('no level of effort is stated');
      const first = await probe(c, { messages, effort: low, ...roomy });
      measured(first, ['end']);
      const next = [...messages, kept(first), said('And 18 times 23?')];
      seen['changed'] = measured(await probe(c, { messages: next, effort: high, ...roomy }), ['end']);
      const hard = [said('Plan a seating order for nine guests with six rules of your own, and prove it.')];
      const tight = await probe(c, { messages: hard, effort: high, maxOutputTokens: 200 });
      seen['limit200'] = measured(tight, ['end', 'length', 'no room']);
      return seen;
    },
  },
];
