import { XinuError } from '../errors.ts';
import type { Tool } from './types.ts';

export const TOOL_CALL = 'tool_call';

/** What the model writes to use a tool that is not among those it was given. The executor puts the target in its place. */
export const toolCall: Tool = {
  name: TOOL_CALL,
  description: 'Call a tool found by tool_search.',
  load: 'always',
  operations: {
    call: {
      schema: {
        type: 'object',
        properties: { name: { type: 'string' }, operation: { type: 'string' }, args: { type: 'object' } },
        required: ['name', 'operation', 'args'],
        additionalProperties: false,
      },
      // Never read: the effect, what it deletes and the labels are those of the target.
      effect: () => 'external_effect',
      reach: 'own',
      deletes: 'by_call',
      labels: 'per_result',
    },
  },
  run: () => Promise.reject(new XinuError('unsupported', 'a call names another tool')),
};
