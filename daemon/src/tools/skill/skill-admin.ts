import type { Json } from '@xinu/proto';
import type { Library } from '../../skills/library.ts';
import type { SkillProposal } from '../../skills/change.ts';
import type { Learning } from '../../skills/learn/learning.ts';
import type { SkillProposals } from '../../skills/proposing.ts';
import { facts } from '../files/parts.ts';
import { NONE } from '../labels.ts';
import type { Tool } from '../types.ts';

const text = (maxLength: number): Json => ({ type: 'string', minLength: 1, maxLength });

/** Tells which skills there are and why some are off. Nothing in the answer is a word of somebody else. */
export const skillAdminTool = (o: {
  library: Library;
  proposals: Pick<SkillProposals, 'propose'>;
  learning: Pick<Learning, 'ask'>;
  /** What this bot learned over time, as far as it is of this space. */
  learned: (at: { bot: string; space: string }) => Json[];
}): Tool => ({
  name: 'skill_admin',
  description:
    'List your skills with how often each was used and why some are off, show what one of them hides from the eye, or propose a new one or a change of one, which the owner accepts on a card; `learned` tells what you learned over time. When you read somewhere how it is done, say in `from` where. When the owner wants you to look back each week and propose changes by yourself, `learn` puts that question on a card. A change needs the digest that list gave, an example, and the whole new text of each file that changes.',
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
    learned: {
      effect: 'read',
      labels: { readsPrivate: false, returnsUntrusted: false },
      schema: { type: 'object', properties: {}, additionalProperties: false },
    },
    learn: {
      effect: 'internal_write',
      deletes: false,
      labels: { readsPrivate: false, returnsUntrusted: false },
      schema: { type: 'object', properties: {}, additionalProperties: false },
    },
    propose: {
      effect: 'internal_write',
      deletes: false,
      labels: { readsPrivate: false, returnsUntrusted: false },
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
          from: text(300),
          evidence: { type: 'array', maxItems: 20, items: text(64) },
        },
        required: ['change', 'scope', 'name', 'reason'],
        additionalProperties: false,
      },
    },
  },
  notYet: {
    tools: {
      kind: 'needs_you',
      what: 'This bot may not propose changes. You can give it that tool in Settings.',
      nearest: 'It can say in the chat what it would do differently.',
    },
  },
  async run(op, args, ctx) {
    if (op === 'show') {
      const skill = await o.library.show(ctx.bot, ctx.space, (args as { name: string }).name);
      return { content: facts({ ...skill } as unknown as Json), origin: 'system', labels: NONE };
    }
    if (op === 'learned')
      return { content: facts({ learned: o.learned(ctx) }), origin: 'system', labels: NONE };
    if (op === 'propose') {
      const { bot, space, threadId, runId, signal } = ctx;
      const by = { bot, space, threadId, runId, signal };
      const done = await o.proposals.propose(args as SkillProposal, by);
      if ('dropped' in done)
        // One of a few sentences of ours: the second opinion has read the cases, and hands no word on.
        return {
          ...{ origin: 'system', labels: NONE },
          content: facts({ status: 'dropped', reason: done.dropped }),
        };
      const { proposalId, tried } = done;
      const said = { status: 'queued', proposalId, ...(tried === undefined ? {} : { tried }) };
      // What a script of its own wrote in the trial is not told by the owner, and not by us.
      const origin = tried === undefined ? 'system' : 'agent';
      return { content: facts(said as unknown as Json), origin, labels: NONE };
    }
    if (op === 'learn') {
      const status = await o.learning.ask(ctx);
      const note =
        status === 'on'
          ? 'It looks back each week already.'
          : 'The question is on a card. Only the owner turns it on.';
      return { content: facts({ status, note }), origin: 'system', labels: NONE };
    }
    const { includeDisabled = false } = args as { includeDisabled?: boolean };
    const all = await o.library.states(ctx.bot, ctx.space);
    const skills = all.filter((s) => includeDisabled || s.enabled);
    return { content: facts({ skills: skills as unknown as Json }), origin: 'system', labels: NONE };
  },
  summary: (op) =>
    op === 'propose'
      ? 'Writing down a better way to do it'
      : op === 'learn'
        ? 'Asking whether to look back each week'
        : 'Looking at what it can do',
});
