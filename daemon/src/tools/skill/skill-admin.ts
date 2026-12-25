import type { Json } from '@xinu/proto';
import type { Library } from '../../skills/library.ts';
import { facts } from '../files/parts.ts';
import { NONE } from '../labels.ts';
import type { Tool } from '../types.ts';

const text = (maxLength: number): Json => ({ type: 'string', minLength: 1, maxLength });

/** Tells which skills there are and why some are off. Nothing in the answer is a word of somebody else. */
export const skillAdminTool = (o: { library: Library }): Tool => ({
  name: 'skill_admin',
  description:
    'List your skills with how often each was used and why some are off, show what one of them hides from the eye, or propose a change of one.',
  load: 'deferred',
  operations: {
    list: {
      effect: 'read',
      labels: { readsPrivate: false, returnsUntrusted: false },
      schema: {
        type: 'object',
        properties: { includeDisabled: { type: 'boolean' } },
        additionalProperties: false,
      },
    },
    show: {
      effect: 'read',
      labels: { readsPrivate: false, returnsUntrusted: false },
      schema: {
        type: 'object',
        properties: { name: text(200) },
        required: ['name'],
        additionalProperties: false,
      },
    },
    propose: {
      effect: 'internal_write',
      labels: { readsPrivate: false, returnsUntrusted: false },
      notYet: 'propose',
      schema: {
        type: 'object',
        properties: {
          change: { type: 'string', enum: ['create', 'edit', 'retire'] },
          scope: { type: 'string', enum: ['bot', 'shared'] },
          name: text(64),
          reason: text(500),
          baseDigest: text(64),
          files: {
            type: 'array',
            maxItems: 200,
            items: {
              type: 'object',
              properties: { path: text(300), content: { type: 'string', maxLength: 100_000 } },
              required: ['path', 'content'],
              additionalProperties: false,
            },
          },
          removed: { type: 'array', maxItems: 200, items: text(300) },
          example: {
            type: 'object',
            properties: { input: text(2_000), expected: text(2_000) },
            required: ['input', 'expected'],
            additionalProperties: false,
          },
          evidence: { type: 'array', maxItems: 20, items: text(64) },
        },
        required: ['change', 'scope', 'name', 'reason'],
        additionalProperties: false,
      },
    },
  },
  notYet: {
    propose: {
      kind: 'not_built',
      what: 'Xinu Bot cannot propose a change of a skill yet.',
      nearest: 'You can change the file yourself in Settings.',
      lane: 'L27b',
    },
  },
  async run(op, args, ctx) {
    if (op === 'show') {
      const skill = await o.library.show(ctx.bot, ctx.space, (args as { name: string }).name);
      return { content: facts({ ...skill } as unknown as Json), origin: 'system', labels: NONE };
    }
    const { includeDisabled = false } = args as { includeDisabled?: boolean };
    const all = await o.library.states(ctx.bot, ctx.space);
    const skills = all.filter((s) => includeDisabled || s.enabled);
    return { content: facts({ skills: skills as unknown as Json }), origin: 'system', labels: NONE };
  },
  summary: () => 'Looking at the skills',
});
