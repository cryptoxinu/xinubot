import type { Json, JsonObject } from '@xinu/proto';
import type { Adapter, AdapterLoader, WireBlock, WireCall, WireEvent } from '../../../src/models/wire.ts';
import type { Clock } from '../../../src/ports.ts';
import type { ScriptedProvider, Seen } from './script.ts';

const bodyOf = (b: WireBlock): string => {
  if (b.type === 'text') return b.text;
  if (b.type === 'image') return `${b.mediaType}:${Buffer.from(b.bytes).toString('base64')}`;
  if (b.type === 'tool_result') return JSON.stringify([b.callId, b.isError, b.content.map(bodyOf)]);
  if (b.type === 'tool_call') return JSON.stringify([b.id, b.name, b.args]);
  return JSON.stringify(b.state);
};

function read(call: WireCall, provider: string): Seen {
  return {
    ...{ provider, model: call.model, key: call.key, effort: call.effort, maxOutput: call.maxOutputTokens },
    head: [
      ...call.tools.map((t) => ({
        body: JSON.stringify([t.name, t.description, t.parameters]),
        mark: false,
      })),
      ...call.system.map((s) => ({ body: s.text, mark: s.mark })),
    ],
    blocks: call.messages.flatMap((m) =>
      m.content.map((b, i) => ({
        ...{ role: m.role, type: b.type, body: bodyOf(b), mark: m.mark && i === m.content.length - 1 },
        ...(b.type === 'text' ? { text: b.text } : {}),
        ...(b.type === 'state' ? { state: (b.state as { signature: string }).signature } : {}),
      })),
    ),
    tools: call.tools.map((t) => t.name),
    schema: call.schema,
    explicit: true,
    tellsWrites: true,
  };
}

const parsed = (args: string): Json => {
  try {
    return JSON.parse(args) as Json;
  } catch {
    return { invalid: args.slice(0, 2_000) };
  }
};
const STATUS = {
  ...{ provider_capacity: 429, provider_quota: 402, provider_auth: 401, provider_error: 500 },
  ...{ context_too_long: 400, invalid_argument: 400, model_missing: 404 },
};
const WORDS: Partial<Record<keyof typeof STATUS, string>> = { context_too_long: 'the prompt is too long' };

/** The scripted provider without HTTP, under the real client: for the tests of the lanes above this one. */
export function inProcess(o: { script: ScriptedProvider; clock: Clock; provider?: string }): AdapterLoader {
  const adapter: Adapter = {
    async *stream(call: WireCall): AsyncGenerator<WireEvent> {
      const seen = read(call, o.provider ?? 'fake');
      const images = seen.blocks.filter((b) => b.type === 'image').reduce((n, b) => n + b.body.length, 0);
      const bytes = [...seen.head, ...seen.blocks].reduce((n, b) => n + Buffer.byteLength(b.body), 0);
      await call.transport.pass(Math.max(0, bytes - images));
      const gone = new Promise<'gone'>((resolve) =>
        call.transport.signal.addEventListener('abort', () => resolve('gone'), { once: true }),
      );
      let calls = 0;
      for (const b of o.script.play(seen)) {
        if (b.type === 'stall') {
          const over = new Promise<'over'>((resolve) => o.clock.setTimer(b.ms, () => resolve('over')));
          if ((await Promise.race([over, gone])) === 'gone') throw new Error('closed');
        } else if (b.type === 'raw') throw new Error('raw frames need the wire');
        else if (b.type === 'cut') throw new Error('the connection was cut');
        else if (b.type === 'breaks') {
          call.transport.broken = true;
          throw new Error('the connection broke');
        } else if (b.type === 'error') {
          const status = b.error.status ?? STATUS[b.error.code];
          const wait = b.error.retryAfterMs;
          const headers = new Headers(wait === undefined ? {} : { 'retry-after': String(wait / 1000) });
          const body = WORDS[b.error.code] ?? '';
          if (!b.begun) {
            call.transport.failure = { status, headers, body };
            throw new Error('refused');
          }
          yield { type: 'failure', status, body };
          return;
        } else if (b.type === 'text') {
          for (const text of b.chunks) yield { type: 'text', index: b.index, text, done: false };
          yield { type: 'text', index: b.index, text: '', done: true };
        } else if (b.type === 'think') {
          yield { type: 'state', state: { text: b.text, signature: b.state } satisfies JsonObject };
        } else if (b.type === 'call') {
          const id = b.id ?? `call_${call.messages.length}_${calls}`;
          calls += 1;
          yield { type: 'tool_call', id, name: b.name, args: parsed(b.args) };
        } else
          yield {
            type: 'finish',
            reason: b.reason,
            usage: b.usage === null ? null : { ...b.usage, units: {} },
          };
      }
    },
  };
  return () => Promise.resolve(adapter);
}
