import type { Labels } from '@xinu/proto';
import type { Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { NONE } from '../tools/labels.ts';
import type { ToolResult } from '../tools/types.ts';
import { keptViews } from './keep.ts';
import type { StoredView } from './store.ts';

/** What a bot is told of the views that the owner keeps, and which of them it can reach from a conversation. */

type Reader = Pick<Tx, 'prepare'>;
export interface Here {
  bot: string;
  space: string;
  threadId: string;
}

/**
 * A kept view is its bot's in every conversation of its space. What only one device sees is read nowhere else, and
 * nothing is carried out of such a conversation into a view that all of them see.
 */
export function reach(
  r: Reader,
  view: Pick<StoredView, 'bot' | 'space' | 'threadId' | 'keptAt'>,
  here: Here,
): {
  mayRead: boolean;
  mayChange: boolean;
} {
  if (view.bot !== here.bot) return { mayRead: false, mayChange: false };
  if (view.threadId === here.threadId) return { mayRead: true, mayChange: true };
  if (view.keptAt === null || view.space !== here.space) return { mayRead: false, mayChange: false };
  const [from, to] = [deviceOf(r, view.threadId), deviceOf(r, here.threadId)];
  return { mayRead: from === null || from === to, mayChange: from === to };
}

const deviceOf = (r: Reader, threadId: string): string | null => {
  const row = r.prepare('SELECT private_to FROM threads WHERE id = ?').get([threadId]);
  return typeof row?.['private_to'] === 'string' ? row['private_to'] : null;
};

export const asksForKept = (words: string): boolean => /^\W*kept\W*$/i.test(words);

/** The kept views by name. They carry the marks of what is in them, so they are told only when a bot asks. */
export function keptList(r: Reader, here: Here): ToolResult {
  const mine = keptViews(r, { bot: here.bot }).filter((v) => reach(r, v, here).mayRead);
  const labels = mine
    .map(
      (v) =>
        JSON.parse(
          String(r.prepare('SELECT labels FROM views WHERE id = ?').get([v.id])?.['labels']),
        ) as Labels,
    )
    .reduce(unionLabels, NONE);
  const lines = mine.map((v) => `- ${JSON.stringify(v.name)}: ${v.id}, revision ${v.rev}`);
  const text =
    lines.length === 0
      ? 'The owner keeps none of your views here.'
      : `The owner keeps these of your views. \`change\` with the id or the name reads one, and with \`ops\` changes it, from any conversation.\n${lines.join('\n')}`;
  return {
    ...{ origin: labels.untrusted ? 'untrusted' : 'system', labels },
    content: [{ type: 'text', text }],
  };
}
