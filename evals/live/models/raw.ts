import { type Obj, listOf, objOf } from '../../../daemon/src/models/adapters/usage.ts';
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
  asks(wire, m.capabilities.includes('reasoning')).map(({ choice }) => ({
    events:
      choice === 'any' || choice === 'named'
        ? [{ tool_call: { name: NAME, args: { key: 'alpha' } } }, { stop: 'tool_calls' }]
        : [{ text: 'ready' }, { stop: 'end' }],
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

export interface Heard {
  said: string;
  telling: boolean;
}
const ANSWERED = 'accepted, answered';
const CALLED = 'accepted, called the tool';
const NAMED = ', names the control';

/**
 * The words by which a vendor's refusal shows that it speaks of the control, and not of the request in general: the name
 * of the field, or a tool that is forced. That a model has no tools at all says nothing about a choice between them.
 */
const TOOL = '(?:tools?|functions?)';
const MUST = '(?:forc(?:e|es|ed|ing)|mandatory|compulsory|requir(?:e|es|ed|ing))';
const CHOICE = new RegExp(
  [
    'tool[_ ]?(?:choice|config)|function[_ ]?calling',
    `\\b(?:forc(?:e|es|ed|ing)|mandatory|compulsory)\\b.{0,40}\\b${TOOL}\\b`,
    `\\b${MUST} (?:(?:a|an|any|the|one|specific) )*${TOOL}[ _-]?(?:calls?|use|usage)\\b`,
    `\\b${TOOL}[ _-]?(?:calls?|use|usage)\\b.{0,20}\\b(?:be )?(?:forced|mandatory|compulsory|required)\\b`,
  ].join('|'),
  'i',
);
const REASONING = /thinking|reasoning/i;
function controlsOf(a: Ask): RegExp[] {
  return [
    ...(a.choice === undefined ? [] : [CHOICE]),
    ...(a.thinking === undefined ? [] : [REASONING]),
    ...(a.temperature === undefined ? [] : [/temperature/i]),
    ...(a.begun === undefined ? [] : [/prefill|assistant|\brole\b|(end|last)[^"]{0,40}(user|message|turn)/i]),
    ...(a.marks === undefined ? [] : [/cache_control|cache (mark|breakpoint|block)/i]),
  ];
}
/** That something is not possible or not allowed. */
const DENIED =
  /\b(not|cannot|can't|doesn't|isn't|unsupported|unavailable|incompatible|deprecated|disallowed|forbidden|only|must|invalid value|maximum|at most|too many|exceeds?)\b/i;

/** What a vendor's error says, and the field that it names. */
function wordsOf(body: string): { message: string; field: string } {
  try {
    const e = objOf(objOf(JSON.parse(body))['error']);
    const [message, field] = [e['message'], e['param']].map((v) => (typeof v === 'string' ? v : ''));
    if (message) return { message, field: field ?? '' };
  } catch {
    // Not in the usual form: all of it is looked at.
  }
  return { message: body, field: '' };
}
/** One sentence names the control and denies it. */
const names = (a: Ask, { message, field }: ReturnType<typeof wordsOf>): boolean =>
  message
    .split(/[.!?;]\s+/)
    .some((s) => DENIED.test(s) && controlsOf(a).some((control) => control.test(`${field}: ${s}`)));

/** The vendor's own words for a person to read: short, on one line, without the key or anything else that long. */
const shown = (message: string, key: string | null): string =>
  (key === null ? message : message.replaceAll(key, '…'))
    .replace(/[\w-]{24,}/g, '…')
    .replace(/[\s\p{C}]+/gu, ' ')
    .trim()
    .slice(0, 240);

/**
 * Whether what was heard shows what this request was made for: a forced tool was called, a forbidden one was not, any
 * other control left an answer, or the vendor refused the control by its name. An outage, a limit, silence and an empty
 * answer show nothing. The first request has no control that could be refused.
 */
export function shows(a: Ask, said: string | number | undefined): boolean {
  if (/^refused: 4\d\d /.test(String(said)) && String(said).endsWith(NAMED)) return a.id !== 'choice.auto';
  if (a.choice === 'any' || a.choice === 'named') return said === CALLED;
  return said === ANSWERED || (a.choice === 'auto' && said === CALLED);
}

/** What came in the frames of an answer: words, calls of the tool, and the format's own sign that it is over. */
function heardIn(wire: Wire, body: string): { words: string; called: boolean; over: boolean } {
  let [words, called, over] = ['', false, false];
  const add = (text: unknown): void => {
    if (typeof text === 'string') words += text;
  };
  for (const [, data = ''] of body.matchAll(/^data: ?(\{.*\})\s*$/gm)) {
    let f: Obj;
    try {
      f = JSON.parse(data) as Obj;
    } catch {
      continue;
    }
    if (wire === 'anthropic') {
      add(objOf(f['delta'])['text']);
      add(objOf(f['content_block'])['text']);
      called ||= objOf(f['content_block'])['name'] === NAME;
      over ||= typeof objOf(f['delta'])['stop_reason'] === 'string';
    } else if (wire === 'openai') {
      if (f['type'] === 'response.output_text.delta') add(f['delta']);
      called ||= f['type'] === 'response.output_item.done' && objOf(f['item'])['name'] === NAME;
      over ||= f['type'] === 'response.completed' || f['type'] === 'response.incomplete';
    } else if (wire === 'google') {
      const [c = {}] = listOf(f['candidates']);
      for (const p of listOf(objOf(c['content'])['parts'])) {
        if (p['thought'] !== true) add(p['text']);
        called ||= objOf(p['functionCall'])['name'] === NAME;
      }
      over ||= typeof c['finishReason'] === 'string';
    } else {
      const [c = {}] = listOf(f['choices']);
      const delta = objOf(c['delta']);
      add(delta['content']);
      called ||= listOf(delta['tool_calls']).some((x) => objOf(x['function'])['name'] === NAME);
      over ||= typeof c['finish_reason'] === 'string';
    }
  }
  return { words, called, over };
}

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
  const told = (said: string): Heard => ({ said, telling: shows(a, said) });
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
      const { code } = classify({ status: res.status, headers: res.headers, body: text }, 0);
      const refusal = `refused: ${res.status} ${shortCode(text)}`;
      if (code !== 'invalid_argument') return told(refusal);
      const said = wordsOf(text);
      if (names(a, said)) return told(`${refusal}${NAMED}`);
      return told(`${refusal}, unknown, look at it: "${shown(said.message, lab.key)}"`);
    }
    if (/"type"\s*:\s*"error"|"error"\s*:\s*\{/.test(text))
      return told(`refused in the stream: ${shortCode(text)}`);
    const { words, called, over } = heardIn(wire, text);
    if (!over) return told('an answer without an end');
    return told(called ? CALLED : words.trim() === '' ? 'accepted, an empty answer' : ANSWERED);
  } catch (e) {
    return told(`no answer: ${e instanceof Error ? e.name : 'unknown'}`);
  } finally {
    lab.ledger.settle(ticket, cost, free);
  }
}
