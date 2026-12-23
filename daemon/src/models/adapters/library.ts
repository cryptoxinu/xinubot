import type {
  LanguageModelV4,
  LanguageModelV4CallOptions,
  LanguageModelV4Prompt,
  LanguageModelV4ToolResultPart,
  LanguageModelV4Usage,
  SharedV4ProviderMetadata,
  SharedV4ProviderOptions,
} from '@ai-sdk/provider';
import type { Json, JsonObject } from '@xinu/proto';
import type { TokenUsage } from '../types.ts';
import type { Early, WireBlock, WireCall, WireEvent, WireMessage } from '../wire.ts';

const INVALID_CHARS = 2_000;

/** Where the provider's own usage object keeps each count, as a path with dots. */
export interface Counts {
  input: string;
  output: string;
  /** Of input and output together. */
  total?: string;
  cachedRead: string;
  /** Missing: this format has no count of written tokens. */
  cacheWrite?: string;
}

export interface Dialect {
  model(c: WireCall): LanguageModelV4;
  options(c: WireCall): SharedV4ProviderOptions;
  /** What marks the end of a cached part. */
  mark?(c: WireCall): SharedV4ProviderOptions;
  /** The id of a vendor tool of this wire format, for the library. */
  vendorTool?(type: string): `${string}.${string}`;
  /** The server takes one system message at most, and text alone in a tool result. */
  plain?: true;
  counts: Counts;
  /** Read from what comes with the end of an answer that was refused before its first piece. */
  early?(meta: Record<string, unknown>): Early | null;
  /** The library made this id up. */
  madeUp?(id: string, raw: ReadonlySet<string>): boolean;
}

type Assistant = Extract<LanguageModelV4Prompt[number], { role: 'assistant' }>;
type User = Extract<LanguageModelV4Prompt[number], { role: 'user' }>;
type FilePart = Extract<User['content'][number], { type: 'file' }>;

/** Keys in one order, whatever order the caller used, so that equal requests are equal bytes. */
function sorted<T>(v: T): T {
  if (Array.isArray(v)) return v.map(sorted) as T;
  if (typeof v !== 'object' || v === null) return v;
  return Object.fromEntries(
    Object.entries(v)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, x]) => [k, sorted(x)]),
  ) as T;
}

const image = (b: Extract<WireBlock, { type: 'image' }>): FilePart => ({
  ...{ type: 'file', mediaType: b.mediaType, data: { type: 'data', data: b.bytes } },
});
const textOf = (content: WireBlock[]): string =>
  content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n');
const join = (
  a: SharedV4ProviderOptions | undefined,
  b: SharedV4ProviderOptions,
): SharedV4ProviderOptions => {
  const all = { ...a };
  for (const [k, v] of Object.entries(b)) all[k] = { ...all[k], ...v };
  return all;
};

function assistant(m: WireMessage, mark: SharedV4ProviderOptions | null): Assistant | null {
  const parts: Assistant['content'] = [];
  for (const b of m.content) {
    if (b.type === 'text') {
      if (b.text !== '') parts.push({ type: 'text', text: b.text });
    } else if (b.type === 'tool_call') {
      parts.push({ type: 'tool-call', toolCallId: b.id, toolName: b.name, input: b.args });
    } else if (b.type === 'state') {
      const { kind, text, options } = b.state;
      const providerOptions = options as SharedV4ProviderOptions;
      if (kind === 'reasoning')
        parts.push({ type: 'reasoning', text: typeof text === 'string' ? text : '', providerOptions });
      else {
        const last = parts.at(-1);
        if (last !== undefined) last.providerOptions = join(last.providerOptions, providerOptions);
      }
    }
  }
  const last = parts.findLast((p) => p.type !== 'reasoning');
  if (mark !== null && last !== undefined) last.providerOptions = join(last.providerOptions, mark);
  return parts.length === 0 ? null : { role: 'assistant', content: parts };
}

function result(
  b: Extract<WireBlock, { type: 'tool_result' }>,
  plain: boolean,
): LanguageModelV4ToolResultPart {
  const pictures = b.content.filter((c) => c.type === 'image');
  const head = { type: 'tool-result', toolCallId: b.callId, toolName: b.name } as const;
  const text = textOf(b.content);
  if (pictures.length === 0 || plain)
    return { ...head, output: { type: b.isError ? 'error-text' : 'text', value: text } };
  const words = b.isError ? `Error: ${text}` : text;
  return {
    ...head,
    output: {
      type: 'content',
      value: [...(words === '' ? [] : [{ type: 'text' as const, text: words }]), ...pictures.map(image)],
    },
  };
}

/** One turn of the user: all results of the answer before it in one message, in the order of its calls; then the rest. */
function user(
  group: WireMessage[],
  callOrder: string[],
  mark: SharedV4ProviderOptions | null,
  plain: boolean,
): LanguageModelV4Prompt {
  type Marked<T> = { part: T; from: WireMessage };
  const results: (Marked<LanguageModelV4ToolResultPart> & { at: number })[] = [];
  const rest: Marked<User['content'][number]>[] = [];
  for (const from of group) {
    for (const b of from.content) {
      if (b.type === 'tool_result') {
        const at = callOrder.indexOf(b.callId);
        results.push({ part: result(b, plain), from, at: at < 0 ? callOrder.length : at });
        if (plain)
          rest.push(...b.content.filter((c) => c.type === 'image').map((c) => ({ part: image(c), from })));
      } else if (b.type === 'text') {
        if (b.text !== '') rest.push({ part: { type: 'text', text: b.text }, from });
      } else if (b.type === 'image') rest.push({ part: image(b), from });
    }
  }
  results.sort((a, b) => a.at - b.at);
  if (mark !== null) {
    for (const from of group.filter((g) => g.mark)) {
      const last = [...results, ...rest].findLast((x) => x.from === from)?.part;
      if (last !== undefined) last.providerOptions = join(last.providerOptions, mark);
    }
  }
  return [
    ...(results.length > 0 ? [{ role: 'tool' as const, content: results.map((r) => r.part) }] : []),
    ...(rest.length > 0 ? [{ role: 'user' as const, content: rest.map((r) => r.part) }] : []),
  ];
}

function promptOf(c: WireCall, d: Dialect): LanguageModelV4Prompt {
  const mark = d.mark?.(c) ?? null;
  const system = c.system.filter((s) => s.text !== '');
  const prompt: LanguageModelV4Prompt =
    d.plain === true && system.length > 0
      ? [{ role: 'system', content: system.map((s) => s.text).join('\n\n') }]
      : system.map((s) => ({
          ...{ role: 'system', content: s.text },
          ...(s.mark && mark !== null ? { providerOptions: mark } : {}),
        }));
  let calls: string[] = [];
  for (let i = 0; i < c.messages.length;) {
    const m = c.messages[i];
    if (m?.role === 'assistant') {
      const a = assistant(m, m.mark ? mark : null);
      if (a !== null) prompt.push(a);
      calls = m.content.flatMap((b) => (b.type === 'tool_call' ? [b.id] : []));
      i += 1;
      continue;
    }
    const end = c.messages.findIndex((x, n) => n > i && x.role === 'assistant');
    const group = c.messages.slice(i, end < 0 ? undefined : end);
    prompt.push(...user(group, calls, mark, d.plain === true));
    i += group.length;
  }
  return prompt;
}

function callOptions(c: WireCall, d: Dialect): LanguageModelV4CallOptions {
  const tools = c.tools.map((t): NonNullable<LanguageModelV4CallOptions['tools']>[number] => {
    const inputSchema = sorted(t.parameters);
    const id = t.vendorTool === undefined ? undefined : d.vendorTool?.(t.vendorTool.type);
    return id === undefined
      ? { type: 'function', name: t.name, description: t.description, inputSchema }
      : { type: 'provider', id, name: t.name, args: inputSchema };
  });
  return {
    ...{ prompt: promptOf(c, d), maxOutputTokens: c.maxOutputTokens, abortSignal: c.transport.signal },
    ...(tools.length === 0 ? {} : { tools }),
    ...(c.schema === null
      ? {}
      : { responseFormat: { type: 'json', name: 'answer', schema: sorted(c.schema) } as const }),
    ...{ providerOptions: d.options(c), includeRawChunks: d.madeUp !== undefined },
  };
}

const countAt = (v: unknown, path: string | undefined): number | null => {
  if (path === undefined) return null;
  const n = path
    .split('.')
    .reduce<unknown>((at, k) => (at as Record<string, unknown> | null)?.[k] ?? null, v);
  return Number.isSafeInteger(n) && (n as number) >= 0 ? (n as number) : null;
};

/**
 * The library writes 0 for a count that is missing, so the provider's own object says what was stated. A missing side
 * is worked out from the total; when that cannot be done, nothing is known.
 */
function usageOf(u: LanguageModelV4Usage, at: Counts): TokenUsage | null {
  const total = countAt(u.raw, at.total);
  const stated = { input: countAt(u.raw, at.input) !== null, output: countAt(u.raw, at.output) !== null };
  let all = u.inputTokens.total ?? 0;
  let output = u.outputTokens.total ?? 0;
  if (!stated.output && stated.input && total !== null) output = Math.max(output, total - all);
  else if (!stated.input && stated.output && total !== null) all = total - output;
  else if (!stated.input || !stated.output) return null;
  const { cacheRead: cachedRead = 0, cacheWrite = 0 } = u.inputTokens;
  const input = all - cachedRead - cacheWrite;
  if (![input, cachedRead, cacheWrite, output].every((n) => Number.isSafeInteger(n) && n >= 0)) return null;
  const unreported = (['cachedRead', 'cacheWrite'] as const).filter((k) => countAt(u.raw, at[k]) === null);
  return {
    ...{ input, cachedRead, cacheWrite, output, units: {} },
    ...(unreported.length === 0 ? {} : { unreported }),
  };
}

function argsOf(text: string): Json {
  try {
    return JSON.parse(text === '' ? '{}' : text) as Json;
  } catch {
    return { invalid: text.slice(0, INVALID_CHARS) };
  }
}

function failureOf(e: unknown): WireEvent {
  const f = e as { statusCode?: unknown; data?: unknown; message?: unknown } | string | null;
  const status = typeof f === 'object' && typeof f?.statusCode === 'number' ? f.statusCode : null;
  let body = typeof f === 'string' ? f : '';
  if (typeof f === 'object' && f !== null) {
    const message = typeof f.message === 'string' ? f.message : '';
    body = `${JSON.stringify(f.data ?? (e instanceof Error ? null : f))} ${message}`;
  }
  return { type: 'failure', status, body };
}

const kept = (m: SharedV4ProviderMetadata | undefined): JsonObject | null => {
  const some = Object.entries(m ?? {}).filter(([, v]) => Object.keys(v ?? {}).length > 0);
  return some.length === 0 ? null : (Object.fromEntries(some) as unknown as JsonObject);
};

const REASONS = {
  stop: 'end',
  length: 'length',
  'content-filter': 'refused',
  'tool-calls': 'tool_calls',
  error: 'broken',
  interrupted: 'broken',
} as const;

/** The ids that the provider itself gave to tool calls, in a raw chunk of a compatible endpoint. */
function rawIds(raw: unknown): string[] {
  const choices = (raw as { choices?: { delta?: { tool_calls?: { id?: unknown }[] } }[] } | null)?.choices;
  return (choices?.[0]?.delta?.tool_calls ?? []).flatMap((t) => (typeof t.id === 'string' ? [t.id] : []));
}

/** Sends one request and turns the library's parts into ours. */
export async function* play(c: WireCall, d: Dialect): AsyncGenerator<WireEvent> {
  const { stream } = await d.model(c).doStream(callOptions(c, d));
  const open = new Map<
    string,
    { index: number; text: string; options: SharedV4ProviderOptions | undefined }
  >();
  const given = new Set<string>();
  const used = new Set<string>();
  let texts = 0;
  let calls = 0;
  let begun = false;
  let reasoned = false;
  // An id is used once in the whole history, so that every result finds its call.
  for (const m of c.messages) for (const b of m.content) if (b.type === 'tool_call') used.add(b.id);
  const newId = (): string => {
    let n = calls;
    while (used.has(`call_${c.messages.length}_${n}`)) n += 1;
    return `call_${c.messages.length}_${n}`;
  };
  const begin = (p: { id: string; providerMetadata?: SharedV4ProviderMetadata }, index: number): void =>
    void open.set(p.id, { index, text: '', options: p.providerMetadata });
  const note = (p: { id: string; providerMetadata?: SharedV4ProviderMetadata }) => {
    const b = open.get(p.id);
    if (b !== undefined && p.providerMetadata !== undefined) b.options = join(b.options, p.providerMetadata);
    return b;
  };
  for await (const part of stream) {
    begun ||= /^(text|reasoning|tool)-/.test(part.type);
    switch (part.type) {
      case 'raw':
        for (const id of rawIds(part.rawValue)) given.add(id);
        break;
      case 'text-start':
        begin(part, texts++);
        break;
      case 'text-delta': {
        const b = note(part);
        if (b === undefined || part.delta === '') break;
        b.text += part.delta;
        yield { type: 'text', index: b.index, text: part.delta, done: false };
        break;
      }
      case 'text-end': {
        const b = note(part);
        if (b === undefined) break;
        if (b.text !== '') yield { type: 'text', index: b.index, text: '', done: true };
        const options = kept(b.options);
        // A signature on an empty text has no text to go with, so it goes back as a thought of its own.
        if (options !== null)
          yield {
            type: 'state',
            state: b.text === '' ? { kind: 'reasoning', text: '', options } : { kind: 'before', options },
          };
        break;
      }
      case 'reasoning-start':
        reasoned = true;
        begin(part, -1);
        break;
      case 'reasoning-delta': {
        const b = note(part);
        if (b !== undefined) b.text += part.delta;
        break;
      }
      case 'reasoning-end': {
        const b = note(part);
        const options = kept(b?.options) ?? {};
        if (b !== undefined && (b.text !== '' || Object.keys(options).length > 0))
          yield { type: 'state', state: { kind: 'reasoning', text: b.text, options } };
        break;
      }
      case 'tool-call': {
        const made =
          part.toolCallId === '' || used.has(part.toolCallId) || d.madeUp?.(part.toolCallId, given);
        const id = made === true ? newId() : part.toolCallId;
        used.add(id);
        calls += 1;
        yield { type: 'tool_call', id, name: part.toolName, args: argsOf(part.input) };
        const options = kept(part.providerMetadata);
        if (options !== null) yield { type: 'state', state: { kind: 'before', options } };
        break;
      }
      case 'error':
        yield failureOf(part.error);
        return;
      case 'finish': {
        const { unified, raw } = part.finishReason;
        const other = raw === 'schema_enforcement_failed' ? 'bad_shape' : 'broken';
        const reason = unified === 'other' ? other : REASONS[unified];
        const meta = Object.assign({}, ...Object.values(part.providerMetadata ?? {})) as Record<
          string,
          unknown
        >;
        const early = begun || reason !== 'refused' ? null : (d.early?.(meta) ?? null);
        // Without the provider's own sign of the end, its counts are those of a moment.
        const ended = unified !== 'interrupted' && !(unified === 'error' && raw === undefined);
        yield {
          ...{ type: 'finish', reason, usage: ended ? usageOf(part.usage, d.counts) : null },
          reasoned: reasoned || (part.usage.outputTokens.reasoning ?? 0) > 0,
          ...(early === null ? {} : { early }),
        };
        return;
      }
      // How a call grows does not matter: it is delivered whole. The rest are parts we never ask for.
      case 'tool-input-start':
      case 'tool-input-delta':
      case 'tool-input-end':
      case 'stream-start':
      case 'response-metadata':
      case 'ping':
      case 'source':
      case 'file':
      case 'reasoning-file':
      case 'tool-result':
      case 'tool-approval-request':
      case 'custom':
        break;
    }
  }
}
