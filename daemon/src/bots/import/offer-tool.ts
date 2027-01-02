import type { JsonObject } from '@xinu/proto';
import { isOfOwner } from '../../connections/offers.ts';
import { putNotice } from '../../engine/health.ts';
import { readRun } from '../../engine/rows.ts';
import type { Tx } from '../../store/index.ts';
import { NONE } from '../../tools/labels.ts';
import type { Tool, ToolContext, ToolResult } from '../../tools/types.ts';
import { SPACE_NAMES, isBotSlug } from '../names.ts';
import type { Roster } from '../roster.ts';

export const IMPORT_OFFER = 'import_offer';

/**
 * "Import my old assistant", in the owner's own words (rule 29). It puts one card into the chat, whose button opens the
 * picker of the system. What is picked there the app sends: no bot can name a folder or start an import (rule 1).
 */
export function offerTool(p: { roster: () => Roster }): Tool {
  function offer(t: Tx, into: string | undefined, ctx: ToolContext): ToolResult {
    const run = readRun(t, ctx.runId);
    if (!isOfOwner(run))
      return {
        ...{ content: [], origin: 'system', labels: NONE },
        isError: true,
        applied: false,
        notYet: 'not_by_owner',
      };
    if (into !== undefined) p.roster().require(t, into, ctx.space);
    const open = t
      .prepare(
        `SELECT id FROM cards WHERE state = 'open' AND kind = 'notice' AND thread_id = ? AND body ->> '$.code' = ?`,
      )
      .all([run.threadId, IMPORT_OFFER]);
    for (const { id } of open) t.updateCard(String(id), { state: 'superseded' });
    putNotice(t, {
      ...{ code: IMPORT_OFFER, threadId: run.threadId, runId: run.id, actions: ['open'] },
      text: `Pick the folder of your earlier assistant, or a zip of it. It comes to ${SPACE_NAMES[ctx.space] ?? ctx.space}, and nothing of it holds before you say so.`,
      opens: {
        place: 'import_folder',
        values: { space: ctx.space, ...(into === undefined ? {} : { into }) },
      },
    });
    return answer({
      status: 'offered',
      note: 'A card in this chat opens the picker. The owner picks the folder there; then a list shows what was found.',
    });
  }
  return {
    name: 'earlier_assistant',
    description:
      'Brings over an assistant that the owner used before: its bots, what it knew, its tasks and routines. It puts a card before the owner that opens the picker for its folder.',
    localSummary:
      'Bring over the memory, bots, tasks and routines of an assistant that the owner used before',
    load: 'deferred',
    operations: {
      offer: {
        schema: {
          type: 'object',
          properties: {
            into: {
              ...{ type: 'string', minLength: 1, maxLength: 64 },
              description:
                'The short name of a bot that is here, only when the owner said that it shall go into that one',
            },
          },
          additionalProperties: false,
          description:
            'Only when the owner asked for it. Ask nothing first: the card and the list after it do that.',
        },
        ...{ effect: 'internal_write', deletes: false, labels: NO_LABELS },
      },
    },
    notYet: {
      not_by_owner: {
        kind: 'not_allowed',
        what: 'Only a message of yours can begin an import. An automation or a task of another bot cannot.',
      },
    },
    summary: () => 'Opening the picker for your earlier assistant',
    run: (_op, args, ctx) => {
      const { into } = args as { into?: string };
      return Promise.resolve(ctx.commit((t) => offer(t, isBotSlug(into) ? into : undefined, ctx)));
    },
  };
}
const NO_LABELS = { readsPrivate: false, returnsUntrusted: false };
const answer = (value: JsonObject): ToolResult => ({
  ...{ content: [{ type: 'text', text: JSON.stringify(value) }], origin: 'system', labels: NONE },
});
