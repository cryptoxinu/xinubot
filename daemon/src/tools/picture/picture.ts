import type { Effect, JsonObject, Labels } from '@xinu/proto';
import { dollars } from '../../engine/budget.ts';
import { Quoted, XinuError } from '../../errors.ts';
import type { PictureShape } from '../../models/types.ts';
import type { Made, Order, PictureMaking } from '../../pictures/make/maker.ts';
import { isWanted } from '../../pictures/make/ordered.ts';
import type { PictureOp } from '../../pictures/make/rows.ts';
import type { Store } from '../../store/index.ts';
import { facts } from '../files/parts.ts';
import { pictureType } from '../files/kinds.ts';
import { isDigest } from '../files/read.ts';
import { NONE } from '../labels.ts';
import { type LookParts, source } from '../look/look.ts';
import type { Tool, ToolContext, ToolResult } from '../types.ts';

interface PictureArgs {
  prompt: string;
  shape?: PictureShape;
  by?: 'openai' | 'google';
  /** Of a change. */
  file?: string;
}
export interface PictureToolParts extends Pick<LookParts, 'files' | 'folder'> {
  making: PictureMaking;
  store: () => Store;
  labels: (threadId: string) => Labels;
}

/** Some models take two minutes and more, and a second one may be asked after a first that cost nothing. */
const CALL_MS = 11 * 60_000;
const PROMPT_CHARS = 8_000;
const COMMON: JsonObject = {
  prompt: { type: 'string', minLength: 1, maxLength: PROMPT_CHARS },
  shape: { type: 'string', enum: ['square', 'wide', 'tall'] },
  by: { type: 'string', enum: ['openai', 'google'] },
};

/** Has a model make a picture or change one, with a key of the owner's own (X57). */
export function pictureTool(p: PictureToolParts): Tool {
  /** What the owner did not ask for in their own words costs money, so it is an effect that the policy asks about. */
  const effect =
    (op: PictureOp) =>
    (_: unknown, { runId, threadId }: ToolContext): Effect =>
      p.store().readTx((r) => isWanted(r, runId, op, p.labels(threadId)))
        ? 'internal_write'
        : 'external_effect';

  async function orderOf(op: PictureOp, args: PictureArgs, ctx: ToolContext): Promise<Order> {
    const order = { op, prompt: args.prompt, shape: args.shape ?? null, by: args.by ?? null };
    if (args.file === undefined) return { ...order, source: null };
    const { blob, name, known, head } = await source(p, args.file, ctx);
    if (pictureType(head) === null) throw new XinuError('invalid_file', `${name} is no picture`);
    return { ...order, source: { blob, labels: known.labels, name: isDigest(name) ? null : name } };
  }

  function result(made: Made, ctx: ToolContext): ToolResult {
    const isOutside = ctx.key !== undefined;
    const ours = { origin: 'agent' as const, labels: NONE };
    if (made.ok)
      return {
        ...{ ...ours, content: facts(made.value), files: [made.blob] },
        ...(isOutside
          ? { receipt: { level: 'read_back' as const, ref: { blob: made.blob }, at: ctx.clock.now() } }
          : {}),
      };
    // Whatever was paid, there is no picture, and nothing outside has changed.
    if (made.none === true) return { ...ours, content: [], notYet: 'no_key' };
    return { ...ours, content: facts(made.value), isError: true, ...(isOutside ? { applied: false } : {}) };
  }

  return {
    name: 'picture',
    description:
      'Make a picture with an image model, or change one. `make`: `prompt` says what is to be seen; put in what the owner said and what the chat makes plain, and do not ask them about style. `change`: `file` is the digest of an attachment or of a picture made here, or a path as in `files`; `prompt` says what is to be different. `shape` and `by` only when the owner names a shape or a provider. It costs a few cents of the owner’s own key, and the picture comes into the chat by itself. For a chart or a diagram with exact figures write code instead.',
    localSummary: 'Make a picture from words, or change a photo or picture, with an image model.',
    load: 'deferred',
    operations: {
      make: {
        schema: { type: 'object', properties: COMMON, required: ['prompt'], additionalProperties: false },
        effect: effect('make'),
        ...{ reach: 'own', deletes: false, labels: 'per_result', timeoutMs: CALL_MS },
      },
      change: {
        schema: {
          type: 'object',
          properties: { file: { type: 'string', minLength: 1, maxLength: 4096 }, ...COMMON },
          required: ['file', 'prompt'],
          additionalProperties: false,
        },
        effect: effect('change'),
        ...{ reach: 'own', deletes: false, labels: 'per_result', timeoutMs: CALL_MS },
      },
    },
    notYet: {
      no_key: {
        kind: 'needs_you',
        what: 'Making pictures needs an API key of OpenAI or Google, and none is connected.',
        nearest: 'You can connect one under Connections.',
      },
    },
    async run(op, args, ctx) {
      try {
        return result(await p.making.run(await orderOf(op as PictureOp, args as PictureArgs, ctx), ctx), ctx);
      } catch (e) {
        // An effect that ends in an error counts as unknown, and here it is known that no picture came of it.
        if (ctx.key === undefined || !(e instanceof XinuError) || ctx.signal.aborted) throw e;
        const quoted = e instanceof Quoted;
        return {
          content: facts({ error: `${e.code}: ${e.message}` }),
          origin: quoted ? 'untrusted' : 'agent',
          labels: quoted ? (e.labels ?? { ...NONE, untrusted: true }) : NONE,
          ...{ isError: true, applied: false },
        };
      }
    },
    facts(op, args) {
      const { prompt, file, shape, by } = args as PictureArgs;
      const order = { op: op as PictureOp, by: by ?? null };
      const [first] = p.making.able(order);
      const cost =
        first === undefined || first.usualMicro === null
          ? ''
          : ` It costs about ${dollars(first.usualMicro)}.`;
      const who = first === undefined ? '' : ` with ${first.name} of ${first.vendor}`;
      const target: JsonObject = {
        ...{ picture: op, ...(file === undefined ? {} : { file }) },
        ...{ ...(shape === undefined ? {} : { shape }), ...(by === undefined ? {} : { by }) },
      };
      const text = `${op === 'make' ? 'Make a picture' : 'Change this picture'}${who}.${cost}\n\n${prompt}`;
      return Promise.resolve({
        ...{ subject: null, risks: [], target, account: null, machine: 'host' },
        payload: new TextEncoder().encode(text),
      });
    },
    summary: (op) => (op === 'change' ? 'Changing a picture' : 'Making a picture'),
  };
}
