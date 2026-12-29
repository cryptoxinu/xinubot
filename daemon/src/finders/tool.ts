import type { Json, JsonObject } from '@xinu/proto';
import { readRun } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { isBegunByOwner } from '../policy/steps.ts';
import type { Store, Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { facts } from '../tools/files/parts.ts';
import { NONE } from '../tools/labels.ts';
import type { Tool, ToolContext } from '../tools/types.ts';
import type { Finds } from './book.ts';
import { IS_OPEN, findsWhere, readFind } from './rows.ts';
import { choicesOf } from './shown.ts';
import type { Find } from './types.ts';

const MOST = 50;
const id = { type: 'string', pattern: '^fnd_[0-9A-HJKMNP-TV-Z]{26}$' };
const object = (properties: JsonObject, required: string[] = []): JsonObject => ({
  ...{ type: 'object', properties, required, additionalProperties: false },
});
/** Undefined for one of another space too: whether that has it is not told. */
const inSpace = (t: Parameters<typeof readFind>[0], ctx: ToolContext, of: string): Find => {
  const f = readFind(t, of);
  if (f === null || f.space !== ctx.space)
    throw new XinuError('not_found', 'nothing with this id was noticed here');
  return f;
};

/** What was noticed, for the bots. A bot can prepare and close, and only when the owner has just asked for it. */
export const findsTool = (o: { store: () => Store; finds: Finds; settle: (t: Tx) => void }): Tool => ({
  name: 'finds',
  description:
    'What was noticed by itself in the mail and the calendars of the owner: promises, bills, people who wait, questions without an answer, renewals, parcels, birthdays, meetings. `list` them, ask `why` one is there, or `act` on one when the owner asks you to: remind, hold, done, later, not_right or undo. None of it sends, pays or cancels anything. To answer somebody use draft_message.',
  load: 'deferred',
  operations: {
    list: { effect: 'read', labels: 'per_result', schema: object({ all: { type: 'boolean' } }) },
    why: { effect: 'read', labels: 'per_result', schema: object({ id }, ['id']) },
    act: {
      ...{ effect: 'internal_write', deletes: false, labels: 'per_result' },
      schema: object(
        {
          id,
          act: { type: 'string', enum: ['remind', 'hold', 'done', 'later', 'not_right', 'undo'] },
        },
        ['id', 'act'],
      ),
    },
  },
  run(op, args, ctx) {
    if (op === 'act') {
      const { id: of, act } = args as {
        id: string;
        act: 'remind' | 'hold' | 'done' | 'later' | 'not_right' | 'undo';
      };
      return Promise.resolve(
        ctx.commit((t) => {
          // Each of these can be taken back, so what the owner has just said is enough. Work that something else began, as
          // a mail or a time, has no such word behind it.
          if (!ctx.attended || !isBegunByOwner(t, readRun(t, readRun(t, ctx.runId).rootId)))
            throw new XinuError('unsupported', 'only when the owner has just asked for it');
          const f = inSpace(t, ctx, of);
          const isState = act === 'later' || act === 'not_right' || act === 'undo';
          const { find } = o.finds.act(t, f.id, isState ? { state: act } : { state: 'yes', act }, {
            who: 'bot',
          });
          o.settle(t);
          return { content: facts(lineOf(find)), origin: 'untrusted', labels: find.labels };
        }),
      );
    }
    const found = o.store().readTx((r) => {
      if (op === 'why') return [inSpace(r, ctx, (args as { id: string }).id)];
      const { all = false } = args as { all?: boolean };
      return findsWhere(
        r,
        `space = ? AND title <> '' ${all ? '' : `AND ${IS_OPEN}`} ORDER BY created_at DESC, id DESC LIMIT ${MOST}`,
        [ctx.space],
      );
    });
    const labels = found.map((f) => f.labels).reduce(unionLabels, NONE);
    const content =
      op === 'why' && found[0] !== undefined
        ? {
            ...lineOf(found[0]),
            ...{ why: found[0].why, quote: found[0].quote, from: found[0].from },
            choices: choicesOf(found[0], o.finds.able(ctx.space)),
          }
        : { finds: found.map(lineOf) };
    return Promise.resolve({
      ...{ content: facts(content as unknown as Json), labels },
      origin: found.length === 0 ? 'system' : 'untrusted',
    });
  },
});
const lineOf = (f: Find): JsonObject => ({
  ...{ id: f.id, kind: f.kind, title: f.title, state: f.state },
  ...(f.fields.day === undefined ? {} : { day: f.fields.day }),
  ...(f.prepared.length === 0 ? {} : { prepared: f.prepared.map((p) => p.text) }),
});
