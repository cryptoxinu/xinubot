import { once } from 'node:events';
import { type IncomingMessage, type Server, type ServerResponse, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { TestContext } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import type { Wire } from '../../../src/models/types.ts';
import type { Clock } from '../../../src/ports.ts';
import type { Beat, ScriptError, ScriptModel, ScriptedProvider, Seen } from './script.ts';

type Obj = Record<string, unknown>;
type Block = Seen['blocks'][number];
type Head = Seen['head'][number];
const obj = (v: unknown): Obj => (typeof v === 'object' && v !== null ? (v as Obj) : {});
const list = (v: unknown): Obj[] => (Array.isArray(v) ? v.map(obj) : []);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
/** A piece of a request without its mark. */
function piece(v: Obj): Head {
  const { cache_control, ...rest } = v;
  return { body: JSON.stringify(rest), mark: cache_control !== undefined };
}

export interface WireRequest {
  wire: Wire;
  method: string;
  path: string;
  headers: IncomingMessage['headers'];
  body: string;
  /** The peer closed the connection before the answer had ended. */
  closed: boolean;
}

const BASE = {
  anthropic: '/anthropic/v1',
  openai: '/openai/v1',
  google: '/google/v1beta',
  openai_compatible: '/compat/v1',
};

/** What each vendor's format says, both ways. The shapes follow the vendors' public references of 2026-12-23. */
interface Format {
  key(h: IncomingMessage['headers']): string | null;
  read(b: Obj, path: string): Omit<Seen, 'provider' | 'key'>;
  catalogue(models: ScriptModel[]): JsonObject;
  /** The frames of an answer. */
  open?(seen: Seen, beats: readonly Beat[]): Json[];
  frames(b: Exclude<Beat, { type: 'stall' | 'cut' | 'breaks' | 'error' | 'raw' }>, at: State): Json[];
  close?: string;
  failure(e: ScriptError, status: number, words: Words): JsonObject;
  failureFrame(e: ScriptError, status: number, words: Words): Json;
  named: boolean;
}
interface State {
  n: number;
  items: Json[];
  calls: number;
  malformed?: true;
}
interface Words {
  type: string;
  message: string;
}
const bearer: Format['key'] = (h) => /^Bearer (.+)$/.exec(h.authorization ?? '')?.[1] ?? null;
const head = (h: string | string[] | undefined): string | null => (typeof h === 'string' ? h : null);

const FORMATS: Record<Wire, Format> = {
  anthropic: {
    key: (h) => head(h['x-api-key']),
    named: true,
    read: (b) => ({
      ...{ model: str(b['model']), maxOutput: Number(b['max_tokens']), explicit: true, tellsWrites: true },
      head: [...list(b['tools']).map(piece), ...list(b['system']).map(piece)],
      blocks: list(b['messages']).flatMap((m) =>
        list(m['content']).map((c): Block => ({
          ...{ role: m['role'] as Block['role'], type: str(c['type']), ...piece(c) },
          ...(c['type'] === 'text' ? { text: str(c['text']) } : {}),
          ...(c['type'] === 'thinking' ? { state: str(c['signature']) } : {}),
        })),
      ),
      tools: list(b['tools']).map((t) => str(t['name'])),
      effort: str(obj(b['output_config'])['effort']) || null,
      schema: (obj(obj(b['output_config'])['format'])['schema'] as Json | undefined) ?? null,
    }),
    catalogue: (models) => ({
      data: models.map((m) => ({
        ...{ type: 'model', id: m.model, display_name: m.model, created_at: '2026-12-01T00:00:00Z' },
        ...{ max_input_tokens: m.contextTokens, max_tokens: m.maxOutputTokens ?? 8000 },
        capabilities: {
          image_input: { supported: m.capabilities.includes('images') },
          structured_outputs: { supported: true },
          effort: {
            supported: m.capabilities.includes('reasoning'),
            ...Object.fromEntries(
              (m.efforts ?? ['low', 'medium', 'high']).map((e) => [e, { supported: true }]),
            ),
          },
        },
      })),
      ...{ has_more: false, first_id: models[0]?.model ?? null, last_id: models.at(-1)?.model ?? null },
    }),
    open: (seen, beats) => [
      {
        type: 'message_start',
        message: {
          ...{
            id: 'msg_1',
            type: 'message',
            role: 'assistant',
            model: seen.model,
            content: [],
            stop_reason: null,
          },
          // A scripted silent turn cannot announce a token and then retract it. Raw fault frames
          // keep the usual opening count so that contradictory usage can still be tested.
          usage: {
            input_tokens: 1,
            output_tokens: beats.some((b) => b.type === 'end' && b.usage?.output === 0) ? 0 : 1,
          },
        },
      },
    ],
    frames(b, at) {
      const start = (content_block: Json): Json => ({
        type: 'content_block_start',
        index: at.n,
        content_block,
      });
      const delta = (d: Json): Json => ({ type: 'content_block_delta', index: at.n, delta: d });
      const stop = (): Json => ({ type: 'content_block_stop', index: at.n++ });
      if (b.type === 'text') {
        if (b.chunks.length === 0) return [];
        const parts = b.chunks.map((text) => delta({ type: 'text_delta', text }));
        return [start({ type: 'text', text: '' }), ...parts, stop()];
      }
      if (b.type === 'think')
        return [
          start({ type: 'thinking', thinking: '', signature: '' }),
          delta({ type: 'thinking_delta', thinking: b.text }),
          delta({ type: 'signature_delta', signature: b.state }),
          stop(),
        ];
      if (b.type === 'call') {
        const half = Math.ceil(b.args.length / 2);
        const parts = [b.args.slice(0, half), b.args.slice(half)];
        return [
          start({ type: 'tool_use', id: b.id ?? '', name: b.name, input: {} }),
          ...parts.map((partial_json) => delta({ type: 'input_json_delta', partial_json })),
          stop(),
        ];
      }
      const reasons = {
        ...{ end: 'end_turn', tool_calls: 'tool_use', length: 'max_tokens', refused: 'refusal' },
        bad_shape: 'schema_enforcement_failed',
      };
      const u = b.usage;
      return [
        {
          ...{ type: 'message_delta', delta: { stop_reason: reasons[b.reason], stop_sequence: null } },
          usage:
            u === null
              ? { output_tokens: 0 }
              : {
                  ...{ input_tokens: u.input, output_tokens: u.output },
                  ...{ cache_read_input_tokens: u.cachedRead, cache_creation_input_tokens: u.cacheWrite },
                },
        },
        { type: 'message_stop' },
      ];
    },
    failure: (_e, _s, { type, message }) => ({
      type: 'error',
      error: { type, message },
      request_id: 'req_1',
    }),
    failureFrame: (_e, _s, { type, message }) => ({ type: 'error', error: { type, message } }),
  },

  openai: {
    key: bearer,
    named: true,
    read: (b) => {
      const input = list(b['input']);
      const system = (m: Obj): boolean => m['role'] === 'system' || m['role'] === 'developer';
      return {
        ...{
          model: str(b['model']),
          maxOutput: Number(b['max_output_tokens']),
          explicit: false,
          tellsWrites: true,
        },
        head: [...list(b['tools']).map(piece), ...input.filter(system).map(piece)],
        blocks: input
          .filter((m) => !system(m))
          .flatMap((m): Block[] => {
            const type = str(m['type']);
            if (type === 'function_call' || type === 'reasoning')
              return [
                {
                  ...{ role: 'assistant', type, ...piece(m) },
                  ...(type === 'reasoning' ? { state: str(m['encrypted_content']) } : {}),
                },
              ];
            if (type === 'function_call_output') return [{ role: 'user', type, ...piece(m) }];
            return list(m['content']).map((c) => ({
              ...{ role: m['role'] as Block['role'], type: str(c['type']), ...piece(c) },
              ...(c['text'] === undefined ? {} : { text: str(c['text']) }),
            }));
          }),
        tools: list(b['tools']).map((t) => str(t['name'])),
        effort: str(obj(b['reasoning'])['effort']) || null,
        schema: (obj(obj(b['text'])['format'])['schema'] as Json | undefined) ?? null,
      };
    },
    catalogue: (models) => ({
      object: 'list',
      data: models.map((m) => ({ id: m.model, object: 'model', created: 1_790_000_000, owned_by: 'vendor' })),
    }),
    open: (seen) => [
      {
        ...{ type: 'response.created', sequence_number: 0 },
        response: { id: 'resp_1', created_at: 1_800_000_000, model: seen.model, service_tier: null },
      },
    ],
    frames(b, at) {
      const n = at.n;
      const added = (item: Json): Json => ({ type: 'response.output_item.added', output_index: n, item });
      const done = (item: Json): Json => {
        at.n += 1;
        return { type: 'response.output_item.done', output_index: n, item };
      };
      if (b.type === 'text') {
        const id = `msg_${n}`;
        const text = b.chunks.join('');
        return [
          added({ type: 'message', id, status: 'in_progress', role: 'assistant', content: [] }),
          ...b.chunks.map((delta) => ({
            ...{ type: 'response.output_text.delta', item_id: id, output_index: n, content_index: 0, delta },
          })),
          done({
            type: 'message',
            id,
            status: 'completed',
            role: 'assistant',
            content: [{ type: 'output_text', text }],
          }),
        ];
      }
      if (b.type === 'think') {
        const item = { type: 'reasoning', id: `rs_${n}`, summary: [], encrypted_content: b.state };
        return [added(item), done(item)];
      }
      if (b.type === 'call') {
        at.calls += 1;
        const item = {
          type: 'function_call',
          id: `fc_${n}`,
          call_id: b.id ?? '',
          name: b.name,
          arguments: '',
        };
        const part = (delta: string): Json => ({
          ...{ type: 'response.function_call_arguments.delta', item_id: item.id, output_index: n, delta },
        });
        const half = Math.ceil(b.args.length / 2);
        return [
          added({ ...item, status: 'in_progress' }),
          part(b.args.slice(0, half)),
          part(b.args.slice(half)),
          done({ ...item, arguments: b.args, status: 'completed' }),
        ];
      }
      const refusal: Json[] =
        b.reason === 'refused'
          ? [
              added({ type: 'message', id: 'msg_r', status: 'in_progress', role: 'assistant', content: [] }),
              {
                type: 'response.refusal.delta',
                item_id: 'msg_r',
                output_index: n,
                content_index: 0,
                delta: 'No.',
              },
              {
                type: 'response.refusal.done',
                item_id: 'msg_r',
                output_index: n,
                content_index: 0,
                refusal: 'No.',
              },
              done({
                type: 'message',
                id: 'msg_r',
                status: 'completed',
                content: [{ type: 'refusal', refusal: 'No.' }],
              }),
            ]
          : [];
      const u = b.usage;
      const cut = b.reason === 'length' ? 'max_output_tokens' : b.reason === 'bad_shape' ? 'other' : null;
      return [
        ...refusal,
        {
          type: cut === null ? 'response.completed' : 'response.incomplete',
          sequence_number: 99,
          response: {
            incomplete_details: cut === null ? null : { reason: cut },
            usage:
              u === null
                ? null
                : {
                    input_tokens: u.input + u.cachedRead + u.cacheWrite,
                    input_tokens_details: { cached_tokens: u.cachedRead, cache_write_tokens: u.cacheWrite },
                    ...{ output_tokens: u.output, output_tokens_details: { reasoning_tokens: 0 } },
                    total_tokens: u.input + u.cachedRead + u.cacheWrite + u.output,
                  },
          },
        },
      ];
    },
    failure: (_e, _s, { type, message }) => ({ error: { message, type, param: null, code: type } }),
    failureFrame: (_e, _s, { type, message }) => ({
      ...{ type: 'error', sequence_number: 5, error: { type, code: type, message, param: null } },
    }),
  },

  google: {
    key: (h) => head(h['x-goog-api-key']),
    named: false,
    read(b, path) {
      const config = obj(b['generationConfig']);
      const tools = list(b['tools']).flatMap((t) => list(t['functionDeclarations']));
      return {
        ...{
          model: decodeURIComponent(/models\/([^:]+):/.exec(path)?.[1] ?? ''),
          explicit: false,
          tellsWrites: false,
        },
        head: [...tools.map(piece), ...list(obj(b['systemInstruction'])['parts']).map(piece)],
        blocks: list(b['contents']).flatMap((m) =>
          list(m['parts']).map((p): Block => {
            const state = str(p['thoughtSignature']);
            const type = Object.keys(p).find((k) => k !== 'thoughtSignature' && k !== 'thought') ?? 'text';
            return {
              ...{ role: m['role'] === 'model' ? 'assistant' : 'user', type, ...piece(p) },
              ...(type === 'text' && p['thought'] !== true ? { text: str(p['text']) } : {}),
              ...(state === '' ? {} : { state }),
            };
          }),
        ),
        tools: tools.map((t) => str(t['name'])),
        effort: str(obj(config['thinkingConfig'])['thinkingLevel']) || null,
        schema: ((config['responseJsonSchema'] ?? config['responseSchema']) as Json | undefined) ?? null,
        maxOutput: Number(config['maxOutputTokens']),
      };
    },
    catalogue: (models) => ({
      models: models.map((m) => ({
        ...{ name: `models/${m.model}`, displayName: m.model, inputTokenLimit: m.contextTokens },
        outputTokenLimit: m.maxOutputTokens ?? 8000,
        supportedGenerationMethods: ['generateContent', 'countTokens'],
      })),
    }),
    frames(b, at) {
      const frame = (parts: Json[], rest: JsonObject = {}): Json => ({
        candidates: [{ content: { role: 'model', parts }, index: 0, ...rest }],
      });
      if (b.type === 'text') return b.chunks.map((text) => frame([{ text }]));
      // Its state sits on the part that follows the thought.
      if (b.type === 'think') {
        at.items.push(b.state);
        return [frame([{ text: b.text, thought: true }])];
      }
      if (b.type === 'call') {
        const state = at.items.shift();
        let args: Json;
        try {
          args = JSON.parse(b.args) as Json;
        } catch {
          at.malformed = true;
          return [];
        }
        const functionCall = { ...(b.id === null ? {} : { id: b.id }), name: b.name, args };
        return [frame([{ functionCall, ...(state === undefined ? {} : { thoughtSignature: state }) }])];
      }
      const state = at.items.shift();
      const reasons = {
        end: 'STOP',
        tool_calls: 'STOP',
        length: 'MAX_TOKENS',
        refused: 'SAFETY',
        bad_shape: 'OTHER',
      };
      const last = obj(
        frame(state === undefined ? [] : [{ text: '', thoughtSignature: state }], {
          finishReason: at.malformed === true ? 'MALFORMED_FUNCTION_CALL' : reasons[b.reason],
        }),
      );
      const u = b.usage;
      const used = u && {
        ...{ promptTokenCount: u.input + u.cachedRead, cachedContentTokenCount: u.cachedRead },
        ...{ candidatesTokenCount: u.output, totalTokenCount: u.input + u.cachedRead + u.output },
      };
      return [{ ...last, ...(used === null ? {} : { usageMetadata: used }) }];
    },
    failure: (_e, code, { type, message }) => ({ error: { code, message, status: type, details: [] } }),
    failureFrame: (_e, code, { type, message }) => ({ error: { code, message, status: type } }),
  },

  openai_compatible: {
    key: bearer,
    named: false,
    read: (b) => ({
      ...{ model: str(b['model']), maxOutput: Number(b['max_tokens']), explicit: false, tellsWrites: false },
      head: [
        ...list(b['tools']).map(piece),
        ...list(b['messages'])
          .filter((m) => m['role'] === 'system')
          .map(piece),
      ],
      blocks: list(b['messages'])
        .filter((m) => m['role'] !== 'system')
        .flatMap((m): Block[] => {
          const role: Block['role'] = m['role'] === 'assistant' ? 'assistant' : 'user';
          if (m['role'] === 'tool') return [{ role, type: 'tool_result', ...piece(m) }];
          const parts =
            typeof m['content'] === 'string' ? [{ type: 'text', text: m['content'] }] : list(m['content']);
          return [
            ...parts.map((c) => ({ role, type: str(c['type']), ...piece(c), text: str(obj(c)['text']) })),
            ...list(m['tool_calls']).map((c) => ({ role, type: 'tool_call', ...piece(c) })),
          ];
        }),
      tools: list(b['tools']).map((t) => str(obj(t['function'])['name'])),
      effort: str(b['reasoning_effort']) || null,
      schema: (obj(obj(b['response_format'])['json_schema'])['schema'] as Json | undefined) ?? null,
    }),
    catalogue: (models) => ({
      object: 'list',
      data: models.map((m) => ({
        ...{ id: m.model, object: 'model', created: 1_790_000_000, owned_by: 'vendor' },
        ...{ context_length: m.contextTokens, max_output_length: m.maxOutputTokens ?? 8000 },
        input_modalities: ['text', ...(m.capabilities.includes('images') ? ['image'] : [])],
        supported_features: ['tools', ...(m.capabilities.includes('reasoning') ? ['reasoning'] : [])],
        ...(m.pricing === undefined ? {} : { pricing: m.pricing }),
      })),
    }),
    frames(b, at) {
      const frame = (delta: Json, finish_reason: string | null = null): Json => ({
        ...{ id: 'chatcmpl-1', object: 'chat.completion.chunk', created: 1_800_000_000, model: 'm' },
        choices: [{ index: 0, delta, finish_reason }],
      });
      if (b.type === 'text') return b.chunks.map((content) => frame({ role: 'assistant', content }));
      if (b.type === 'think') return [frame({ role: 'assistant', reasoning_content: b.text })];
      if (b.type === 'call') {
        const index = at.calls++;
        const half = Math.ceil(b.args.length / 2);
        const first = {
          index,
          type: 'function',
          function: { name: b.name, arguments: b.args.slice(0, half) },
        };
        return [
          frame({ tool_calls: [{ ...first, ...(b.id === null ? {} : { id: b.id }) }] }),
          frame({ tool_calls: [{ index, function: { arguments: b.args.slice(half) } }] }),
        ];
      }
      const reasons = {
        end: 'stop',
        tool_calls: 'tool_calls',
        length: 'length',
        refused: 'content_filter',
        bad_shape: 'other',
      };
      const u = b.usage;
      const used: Json[] =
        u === null
          ? []
          : [
              {
                ...{
                  id: 'chatcmpl-1',
                  object: 'chat.completion.chunk',
                  created: 1_800_000_000,
                  model: 'm',
                  choices: [],
                },
                usage: {
                  ...{ prompt_tokens: u.input + u.cachedRead, completion_tokens: u.output },
                  total_tokens: u.input + u.cachedRead + u.output,
                  prompt_tokens_details: { cached_tokens: u.cachedRead },
                },
              },
            ];
      return [frame({}, reasons[b.reason]), ...used];
    },
    close: 'data: [DONE]\n\n',
    failure: (_e, _s, { type, message }) => ({ error: { message, type, code: type } }),
    failureFrame: (_e, _s, { type, message }) => ({ error: { message, type, code: type } }),
  },
};

const STATUS: Record<ScriptError['code'], number> = {
  ...{ provider_capacity: 429, provider_quota: 402, provider_auth: 401, provider_error: 500 },
  ...{ context_too_long: 400, invalid_argument: 400, model_missing: 404 },
};
/** The vendors' own words for each failure. */
const WORDS: Record<ScriptError['code'], Record<'anthropic' | 'openai' | 'google', Words>> = {
  provider_capacity: {
    anthropic: { type: 'rate_limit_error', message: 'This request would exceed your rate limit.' },
    openai: { type: 'rate_limit_exceeded', message: 'Rate limit reached for requests.' },
    google: { type: 'RESOURCE_EXHAUSTED', message: 'Resource has been exhausted.' },
  },
  provider_quota: {
    anthropic: { type: 'billing_error', message: 'Your credit balance is too low.' },
    openai: { type: 'insufficient_quota', message: 'You exceeded your current quota.' },
    google: {
      type: 'RESOURCE_EXHAUSTED',
      message: 'You exceeded your current quota, check your billing details.',
    },
  },
  provider_auth: {
    anthropic: { type: 'authentication_error', message: 'invalid x-api-key' },
    openai: { type: 'invalid_api_key', message: 'Incorrect API key provided.' },
    google: { type: 'UNAUTHENTICATED', message: 'API key not valid.' },
  },
  provider_error: {
    anthropic: { type: 'api_error', message: 'Internal server error' },
    openai: { type: 'server_error', message: 'The server had an error.' },
    google: { type: 'INTERNAL', message: 'An internal error has occurred.' },
  },
  context_too_long: {
    anthropic: {
      type: 'invalid_request_error',
      message: 'prompt is too long: 210000 tokens > 200000 maximum',
    },
    openai: {
      type: 'context_length_exceeded',
      message: 'Your input exceeds the context window of this model.',
    },
    google: {
      type: 'INVALID_ARGUMENT',
      message: 'The input token count (2) exceeds the maximum number of tokens (1).',
    },
  },
  invalid_argument: {
    anthropic: { type: 'invalid_request_error', message: 'messages.1: the history was changed' },
    openai: { type: 'invalid_request_error', message: 'Invalid value.' },
    google: { type: 'INVALID_ARGUMENT', message: 'Request contains an invalid argument.' },
  },
  model_missing: {
    anthropic: { type: 'not_found_error', message: 'model: gone' },
    openai: { type: 'model_not_found', message: 'The model does not exist.' },
    google: { type: 'NOT_FOUND', message: 'models/gone is not found.' },
  },
};

export interface WireServer {
  requests: WireRequest[];
  /** The requests to models, without those for catalogues, and without the judge's when the script does not answer them. */
  calls(): WireRequest[];
  baseUrl(wire: Wire): string;
  /** Answers catalogue requests in place of the script: a status, never, or 200 with something else. */
  catalogue: 'ok' | 'hang' | number | { says: Json };
  /** Headers on every answer. */
  headers: Record<string, string>;
  close(): Promise<void>;
}

/** Speaks the four wire formats on loopback and plays the script. `provider` names the slug behind each format. */
export async function wireServer(
  t: TestContext,
  o: { script: ScriptedProvider; clock: Clock; provider: Partial<Record<Wire, string>> },
): Promise<WireServer> {
  const requests: WireRequest[] = [];
  const answer = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const path = req.url ?? '';
    const wire = (Object.keys(BASE) as Wire[]).find((w) => path.startsWith(`${BASE[w]}/`));
    if (wire === undefined) return void res.writeHead(404).end();
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks).toString('utf8');
    const record: WireRequest = {
      wire,
      path,
      method: req.method ?? '',
      headers: req.headers,
      body,
      closed: false,
    };
    requests.push(record);
    res.on('close', () => (record.closed = !res.writableFinished));
    const format = FORMATS[wire];
    const provider = o.provider[wire] ?? wire;
    const json = (status: number, v: Json, more: Record<string, string> = {}): void =>
      void res
        .writeHead(status, { 'content-type': 'application/json', ...server.headers, ...more })
        .end(JSON.stringify(v));
    if (req.method === 'GET') {
      if (server.catalogue === 'hang') return;
      if (typeof server.catalogue === 'object') return json(200, server.catalogue.says);
      if (server.catalogue !== 'ok') {
        const words = WORDS[server.catalogue === 401 ? 'provider_auth' : 'provider_error'];
        const said = words[wire === 'openai_compatible' ? 'openai' : wire];
        return json(server.catalogue, format.failure({ code: 'provider_error' }, server.catalogue, said));
      }
      return json(200, format.catalogue(o.script.script.models.filter((m) => m.provider === provider)));
    }
    const seen: Seen = {
      ...format.read(obj(JSON.parse(body)), path),
      provider,
      key: format.key(req.headers),
    };
    let beats: Beat[];
    try {
      beats = o.script.play(seen);
    } catch {
      return json(400, { error: 'the script does not go on like this' });
    }
    const send = (frames: Json[]): void => {
      for (const f of frames)
        res.write(`${format.named ? `event: ${str(obj(f)['type'])}\n` : ''}data: ${JSON.stringify(f)}\n\n`);
    };
    const begin = (): void => {
      if (res.headersSent) return;
      res.writeHead(200, { 'content-type': 'text/event-stream', ...server.headers });
      res.flushHeaders();
      send(format.open?.(seen, beats) ?? []);
    };
    const at: State = { n: 0, items: [], calls: 0 };
    for (const b of beats) {
      if (b.type === 'raw') {
        begin();
        send(b.frames);
      } else if (b.type === 'stall') {
        // It ends when the other side has gone, or the timer would keep the process of the test.
        await new Promise<void>((resolve) => {
          const timer = o.clock.setTimer(b.ms, resolve);
          res.once('close', () => {
            timer.cancel();
            resolve();
          });
        });
        if (res.destroyed) return;
      } else if (b.type === 'cut') {
        begin();
        return void setImmediate(() => res.destroy());
      } else if (b.type === 'breaks') {
        return void (b.how === 'reset' ? req.socket.resetAndDestroy() : req.socket.destroy());
      } else if (b.type === 'error') {
        const status = b.error.status ?? STATUS[b.error.code];
        const usual = WORDS[b.error.code][wire === 'openai_compatible' ? 'openai' : wire];
        const said = { ...usual, message: b.error.message ?? usual.message };
        if (b.begun) {
          send([format.failureFrame(b.error, status, said)]);
          return void res.end();
        }
        const wait = b.error.retryAfterMs;
        return json(
          status,
          format.failure(b.error, status, said),
          wait === undefined ? {} : { 'retry-after': String(wait / 1000) },
        );
      } else {
        begin();
        send(format.frames(b, at));
      }
      if (res.destroyed) return;
    }
    if (format.close !== undefined) res.write(format.close);
    res.end();
  };
  const http: Server = createServer((req, res) => {
    answer(req, res).catch(() => res.destroy());
  });
  // A connection that is closed for its age just when the next request goes out on it breaks that one, and whether it
  // does depends on how busy the computer is. Here one breaks only where the script says so.
  http.keepAliveTimeout = 0;
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  const { port } = http.address() as AddressInfo;
  const close = (): Promise<void> => {
    http.closeAllConnections();
    return new Promise((resolve) => http.close(() => resolve()));
  };
  t.after(close);
  const server: WireServer = {
    ...{ requests, close, catalogue: 'ok', headers: {} },
    calls: () =>
      requests.filter(
        (r) =>
          r.method === 'POST' &&
          (o.script.script.judge === true || !r.body.includes('</answer>')) &&
          (o.script.script.sorts === true || !r.body.includes('</mails>')),
      ),
    baseUrl: (wire) => `http://127.0.0.1:${port}${BASE[wire]}`,
  };
  return server;
}
