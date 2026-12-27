import type { JsonObject } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import {
  type CanonicalMessage,
  type ContentBlock,
  type DataClass,
  EFFORTS,
  type ModelEvent,
  type ModelRef,
  type ModelRequest,
  type ToolSchema,
} from '../models/types.ts';

/** What a try-out may ask a model: all of a request but the gate of its cost, which stands on the other side of the door. */
export type Asked = Omit<ModelRequest, 'attempts' | 'left' | 'repeatsBroken' | 'aside'>;

export const MAX_ASKED = 8 * 1024 * 1024;
const NO_PICTURE = '[A picture. A try-out does not send it.]';
const CLASSES: readonly DataClass[] = ['public', 'personal', 'work', 'restricted'];

const no = (what: string): never => {
  throw new XinuError('invalid_argument', `a question of the try-out has no right ${what}`);
};
const text = (v: unknown, what: string): string => (typeof v === 'string' ? v : no(what));
const list = (v: unknown, what: string): unknown[] => (Array.isArray(v) ? v : no(what));
const object = (v: unknown, what: string): JsonObject =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as JsonObject) : no(what);

const refOf = (v: unknown): ModelRef => {
  const { provider, model, profile } = object(v, 'model');
  return {
    ...{ provider: text(provider, 'model'), model: text(model, 'model') },
    ...(profile === undefined ? {} : { profile: text(profile, 'model') }),
  };
};
/** Text, and the calls and answers of our own tools. What only a maker understands stays behind. */
function blocksOf(v: unknown): ContentBlock[] {
  return list(v, 'message').flatMap((one): ContentBlock[] => {
    const b = object(one, 'message');
    if (b['type'] === 'text') return [{ type: 'text', text: text(b['text'], 'text') }];
    if (b['type'] === 'image') return [{ type: 'text', text: NO_PICTURE }];
    if (b['type'] === 'tool_call') {
      const { id, name, args = null } = b;
      return [{ type: 'tool_call', id: text(id, 'call'), name: text(name, 'call'), args }];
    }
    if (b['type'] === 'tool_result')
      return [
        {
          ...{ type: 'tool_result', callId: text(b['callId'], 'answer') },
          ...{ content: blocksOf(b['content']), isError: b['isError'] === true },
        },
      ];
    return b['type'] === 'provider_state' ? [] : no('message');
  });
}
const messageOf = (v: unknown): CanonicalMessage => {
  const { role, content, cacheMark } = object(v, 'message');
  if (role !== 'user' && role !== 'assistant') return no('message');
  return { role, content: blocksOf(content), ...(cacheMark === true ? { cacheMark: true } : {}) };
};
/** A tool that the maker of the model runs by itself would be a way out. */
const toolsOf = (v: unknown): ToolSchema[] =>
  list(v, 'tool').flatMap((one) => {
    const { name, description, parameters, vendorTool } = object(one, 'tool');
    if (vendorTool !== undefined) return [];
    return [
      {
        ...{ name: text(name, 'tool'), description: text(description, 'tool') },
        parameters: object(parameters, 'tool'),
      },
    ];
  });

/**
 * A question built anew from the fields that are known here (R-569). The try-out can be a build that the owner is only
 * trying, so nothing of it goes on as it came. Both sides of the door use this.
 */
export function rebuilt(v: unknown): Asked {
  const q = object(v, 'form');
  const { spaces, dataClass, private: isPrivate, health } = object(q['policy'], 'label');
  const { effort, output, maxOutputTokens } = q;
  const cls = CLASSES.find((c) => c === dataClass) ?? no('label');
  const most = Number.isSafeInteger(maxOutputTokens) ? Number(maxOutputTokens) : no('length');
  const asks = effort === undefined ? undefined : (EFFORTS.find((e) => e === effort) ?? no('effort'));
  return {
    threadId: text(q['threadId'], 'thread'),
    chain: list(q['chain'], 'model').map(refOf),
    policy: {
      ...{ spaces: list(spaces, 'label').map((s) => text(s, 'label')), dataClass: cls },
      // What does not say that it is for everybody is not.
      private: isPrivate !== false,
      // No number from Apple Health is in a copy. A question that does not say so stays on this Mac all the same.
      health: health !== false,
    },
    tools: toolsOf(q['tools']),
    system: list(q['system'], 'text').map((s) => {
      const b = object(s, 'text');
      return { text: text(b['text'], 'text'), ...(b['cacheMark'] === true ? { cacheMark: true } : {}) };
    }),
    messages: list(q['messages'], 'message').map(messageOf),
    maxOutputTokens: most,
    ...(asks === undefined ? {} : { effort: asks }),
    cacheTtl: 'short',
    ...(output === undefined ? {} : { output: object(output, 'shape') }),
  };
}

/** What comes back through the door: the words of the model, and nothing that only its maker can read. */
export const comesBack = (e: ModelEvent): boolean => e.type !== 'opaque';
