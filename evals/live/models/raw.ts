import { classify, knownCode } from '../../../daemon/src/models/errors.ts';
import { SHIPPED, assumedFree, unbilled } from '../../../daemon/src/models/vendor-list.ts';
import type { JSONSchema, ModelInfo, Wire } from '../../../daemon/src/models/types.ts';
import type { Turn } from '../../../daemon/test/support/scripted-provider/script.ts';
import type { LiveLab } from './lab.ts';

/**
 * Requests that the product never sends, to learn what a provider answers to them: a forced tool choice, reasoning
 * switched off, sampling settings, an answer begun by the caller, too many cache marks (rule 27).
 */
export interface Ask {
  id: string;
  choice?: 'auto' | 'none' | 'any' | 'named';
  thinking?: 'off' | 'on';
  temperature?: number;
  begun?: true;
  marks?: number;
}
type Obj = Record<string, unknown>;

const PARAMETERS: JSONSchema = {
  ...{ type: 'object', additionalProperties: false, required: ['key'] },
  properties: { key: { type: 'string' } },
};
const NAME = 'lookup';
const ABOUT = 'Gives the code that belongs to a key.';
const TEXT = 'Good morning. Answer with the word ready.';
const LIMIT = 1_000;

export function asks(wire: Wire, reasoning: boolean): Ask[] {
  const choices = ['auto', 'none', 'any', 'named'] as const;
  return [
    ...choices.map((choice): Ask => ({ id: `choice.${choice}`, choice })),
    ...(reasoning
      ? [
          ...choices.map((choice): Ask => ({ id: `choice.${choice}.thinking`, choice, thinking: 'on' })),
          { id: 'thinking.off', thinking: 'off' as const },
        ]
      : []),
    ...[
      { id: 'temperature', temperature: 0.3 },
      { id: 'begun_answer', begun: true as const },
    ],
    ...(wire === 'anthropic' ? [{ id: 'five_marks', marks: 5 }] : []),
  ];
}
export const asksFake = (wire: Wire, m: ModelInfo): Turn[] =>
  asks(wire, m.capabilities.includes('reasoning')).map(() => ({
    events: [{ text: 'ready' }, { stop: 'end' }],
  }));

/** The body of one such request in a vendor's own format, from its public reference (2026-12-23). */
function bodyOf(wire: Wire, m: ModelInfo, a: Ask): Obj {
  const effort = m.efforts.includes('low') ? 'low' : (m.efforts[0] ?? 'low');
  const { choice, thinking, temperature } = a;
  const heat = temperature === undefined ? {} : { temperature };
  const turns = (role: string): [string, string][] => [
    ['user', TEXT],
    ...(a.begun ? ([[role, 'The word is']] as [string, string][]) : []),
  ];
  if (wire === 'anthropic') {
    const type = { auto: 'auto', none: 'none', any: 'any', named: 'tool' };
    return {
      ...{ model: m.model, max_tokens: LIMIT, stream: true, ...heat },
      messages: turns('assistant').map(([role, content]) => ({ role, content })),
      ...(a.marks === undefined
        ? {}
        : {
            system: Array.from({ length: a.marks }, (_, i) => ({
              ...{ type: 'text', text: `Rule ${i + 1}: be brief.`, cache_control: { type: 'ephemeral' } },
            })),
          }),
      ...(choice === undefined
        ? {}
        : {
            tools: [{ name: NAME, description: ABOUT, input_schema: PARAMETERS }],
            tool_choice: { type: type[choice], ...(choice === 'named' ? { name: NAME } : {}) },
          }),
      ...(thinking === 'off' ? { thinking: { type: 'disabled' } } : {}),
      ...(thinking === 'on' ? { thinking: { type: 'adaptive' }, output_config: { effort } } : {}),
    };
  }
  if (wire === 'google') {
    const mode = { auto: 'AUTO', none: 'NONE', any: 'ANY', named: 'ANY' };
    const level = thinking === 'on' ? { thinkingLevel: effort } : { thinkingBudget: 0 };
    return {
      contents: turns('model').map(([role, text]) => ({ role, parts: [{ text }] })),
      generationConfig: {
        ...{ maxOutputTokens: LIMIT, ...heat },
        ...(thinking === undefined ? {} : { thinkingConfig: level }),
      },
      ...(choice === undefined
        ? {}
        : {
            tools: [
              {
                functionDeclarations: [{ name: NAME, description: ABOUT, parametersJsonSchema: PARAMETERS }],
              },
            ],
            toolConfig: {
              functionCallingConfig: {
                mode: mode[choice],
                ...(choice === 'named' ? { allowedFunctionNames: [NAME] } : {}),
              },
            },
          }),
    };
  }
  const word = { auto: 'auto', none: 'none', any: 'required' };
  const level = thinking === undefined ? null : thinking === 'off' ? 'none' : effort;
  if (wire === 'openai')
    return {
      ...{ model: m.model, max_output_tokens: LIMIT, stream: true, store: false, ...heat },
      input: turns('assistant').map(([role, content]) => ({ role, content })),
      ...(choice === undefined
        ? {}
        : {
            tools: [{ type: 'function', name: NAME, description: ABOUT, parameters: PARAMETERS }],
            tool_choice: choice === 'named' ? { type: 'function', name: NAME } : word[choice],
          }),
      ...(level === null ? {} : { reasoning: { effort: level } }),
    };
  return {
    ...{ model: m.model, max_tokens: LIMIT, stream: true, ...heat },
    messages: turns('assistant').map(([role, content]) => ({ role, content })),
    ...(choice === undefined
      ? {}
      : {
          tools: [{ type: 'function', function: { name: NAME, description: ABOUT, parameters: PARAMETERS } }],
          tool_choice: choice === 'named' ? { type: 'function', function: { name: NAME } } : word[choice],
        }),
    ...(level === null ? {} : { reasoning_effort: level }),
  };
}

const PATHS: Record<Wire, (model: string) => string> = {
  anthropic: () => '/messages',
  openai: () => '/responses',
  google: (model) => `/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`,
  openai_compatible: () => '/chat/completions',
};
function headers(wire: Wire, key: string | null): Record<string, string> {
  const json = { 'content-type': 'application/json', 'user-agent': 'xinud' };
  if (key === null) return json;
  if (wire === 'anthropic') return { ...json, 'x-api-key': key, 'anthropic-version': '2023-06-01' };
  return wire === 'google' ? { ...json, 'x-goog-api-key': key } : { ...json, authorization: `Bearer ${key}` };
}

const shortCode = (body: string): string => knownCode(body) ?? 'no code';

/** `telling`: an answer, or a refusal of what was asked for. An outage, a limit or silence says nothing about it. */
export interface Heard {
  said: string;
  telling: boolean;
}
/** Each format's own sign that an answer is over. */
const OVER = /"(?:stop_reason|finish_reason|finishReason)"\s*:\s*"|"response\.(?:completed|incomplete)"/;

/**
 * One such request. The most it can cost is booked, because its usage is not read; nothing is booked for a refusal that
 * the vendor's own pages call free, and one at the door is counted apart.
 */
export async function askRaw(lab: LiveLab, m: ModelInfo, a: Ask): Promise<Heard> {
  const { wire, baseUrl } = lab.spec;
  const body = JSON.stringify(bodyOf(wire, m, a));
  const u = { requestBytes: Buffer.byteLength(body), ratio: lab.ratio(m.model), maxOutputTokens: LIMIT };
  const worst = lab.host.port('prices').worstCase({ provider: m.provider, model: m.model }, u);
  const ticket = lab.ledger.reserve(worst.micro);
  let cost = worst.micro;
  let free: number | undefined;
  try {
    const res = await fetch(`${baseUrl}${PATHS[wire](m.model)}`, {
      ...{ method: 'POST', headers: headers(wire, lab.key), body, redirect: 'manual' },
      signal: AbortSignal.timeout(120_000),
    });
    const text = await res.text();
    if (!res.ok) {
      if (unbilled(SHIPPED, lab.spec, { status: res.status })) cost = 0;
      else if (assumedFree(res.status)) [cost, free] = [0, worst.micro];
      return {
        said: `refused: ${res.status} ${shortCode(text)}`,
        telling:
          classify({ status: res.status, headers: res.headers, body: text }, 0).code === 'invalid_argument',
      };
    }
    if (/"type"\s*:\s*"error"|"error"\s*:\s*\{/.test(text))
      return { said: `refused in the stream: ${shortCode(text)}`, telling: false };
    if (!OVER.test(text)) return { said: 'an answer without an end', telling: false };
    const call = /"tool_use"|"function_call"|"functionCall"|"tool_calls"\s*:\s*\[\s*\{/.test(text);
    return { said: `accepted, ${call ? 'called the tool' : 'no call'}`, telling: true };
  } catch (e) {
    return { said: `no answer: ${e instanceof Error ? e.name : 'unknown'}`, telling: false };
  } finally {
    lab.ledger.settle(ticket, cost, free);
  }
}
