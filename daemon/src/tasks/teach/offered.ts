import type { MessageBlock } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import { sentencesOf } from '../../memory/pass/own-words.ts';
import { chip } from '../../vault/chip.ts';
import type { Source } from '../../vault/items.ts';
import { nameIn, theirs } from '../../vault/replaced.ts';
import { namesALogin, saysUse } from '../route/using.ts';
import type { Placed } from './keep.ts';
import type { Said } from './said.ts';

/** A value of somebody else that waits beside the owner's own, for "Use this one". */
export interface Offer {
  item: string;
  source: Source;
  /** "your password for point.me" */
  what: string;
  /** What it goes by: "point.me", "point". */
  names: string[];
  /** What the bot has said since. */
  after: string;
}

/** The offers of the last answer that still wait, for the message of the owner that comes right after it. */
function offersBefore(r: Reader, threadId: string, messageId: string): Offer[] {
  const rows = r
    .prepare(
      `SELECT m.blocks FROM messages m, (SELECT n FROM messages WHERE id = ?1) this
       WHERE m.thread_id = ?2 AND m.role = 'bot' AND m.n < this.n
         AND m.n > ifnull((SELECT max(n) FROM messages WHERE thread_id = ?2 AND role = 'owner' AND n < this.n), 0)
       ORDER BY m.n`,
    )
    .all([messageId, threadId])
    .map((x) => JSON.parse(String(x['blocks'])) as MessageBlock[]);
  const textOf = (blocks: readonly MessageBlock[]): string =>
    blocks.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n');
  return rows.flatMap((blocks, i) =>
    blocks.flatMap((b): Offer[] => {
      if (b.type !== 'receipt' || b.change !== 'offered' || b.item === undefined) return [];
      const source =
        b.messageId !== undefined
          ? { messageId: b.messageId }
          : b.cardId !== undefined
            ? { cardId: b.cardId }
            : null;
      const shown = chip(r, b.item);
      if (
        source === null ||
        shown === null ||
        !waits(r, b.item, 'messageId' in source ? source.messageId : source.cardId)
      )
        return [];
      const name = nameIn(shown.title);
      return [
        {
          ...{ item: b.item, source, what: theirs(shown.kind, `${shown.title}, ${shown.hint.user ?? ''}`) },
          names: [name, name.split('.')[0] ?? ''].filter((x) => x.length > 2),
          after: rows
            .slice(i + 1)
            .map(textOf)
            .join('\n')
            .trim(),
        },
      ];
    }),
  );
}
const waits = (r: Reader, item: string, source: string): boolean =>
  r
    .prepare(
      `SELECT 1 AS n FROM vault_takes k JOIN vault_versions v ON v.item_id = k.item_id AND v.version = k.version
         JOIN vault_items i ON i.id = k.item_id
       WHERE k.item_id = ? AND k.source = ? AND v.offered = 1 AND v.held_by IS NULL AND i.version < k.version`,
    )
    .get([item, source]) !== undefined;

/** "Flight number KL1601 or the other one?" is of the flight, so only words for a password or a login count (TK-38). */
const speaksOfIt = (words: string): boolean =>
  namesALogin(words) || /(?<!\p{L})kept yours(?!\p{L})/iu.test(words);
/**
 * "Yes, take that one.", right after the line that offers a password of somebody else: what a tap on "Use this one"
 * does. Code does it when the offer is what was said last, or when the owner says "password" or "login"; where the bot
 * has said something else since, a card asks, and after a question of the bot these words answer that (R-529, point 5).
 * `isAll`: the message says this and nothing more. Beside a card it can be of something else, so a model answers it too.
 */
export function usesIn(
  r: Reader,
  threadId: string,
  said: readonly Said[],
): { placed: Placed; isAll: boolean } | null {
  const [only] = said;
  // Beside something pasted "that one" can be of it, and a text for somebody else says nothing to the bot.
  if (said.length !== 1 || only === undefined || only.hasMore === true || only.announced !== undefined)
    return null;
  const offers = offersBefore(r, threadId, only.messageId);
  if (offers.length === 0) return null;
  const use = saysUse(
    only.words,
    offers.flatMap((o) => o.names),
  );
  if (use === null) return null;
  const words = only.words.toLowerCase();
  const named = offers.filter((o) => o.names.some((n) => words.includes(n.toLowerCase())));
  const meant = named.length > 0 ? named : offers;
  const [first] = meant;
  if (first === undefined) return null;
  const end = sentencesOf(first.after).at(-1)?.text ?? '';
  const isLast = end === '' || speaksOfIt(end);
  if (!use.isNamed && !isLast && end.endsWith('?')) return null;
  const isSure = use.says === 'sure' && meant.length === 1 && (use.isNamed || isLast);
  const { start, end: to } = use;
  const placed: Placed = {
    ...{ messageId: only.messageId, start, end: to, home: 'vault', sure: true },
    uses: { offers: meant, isSure },
  };
  return { placed, isAll: use.isAll && isSure };
}
