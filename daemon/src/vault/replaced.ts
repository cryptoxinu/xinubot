import type { MessageBlock } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import type { SqlDriver, Tx } from '../store/index.ts';
import { chip } from './chip.ts';
import { type SealedItem, type Source, isOffered } from './items.ts';
import { type Kind, KINDS } from './kinds.ts';
import { giving } from './theirs.ts';
import { chipFits } from './visibility.ts';

type Receipt = Extract<MessageBlock, { type: 'receipt' }>;

/** What a value of a kind is called when the name of its item does not say it. */
const NOUN: Partial<Record<Kind, string>> = {
  ...{ login: 'password', wifi: 'password', code: 'code', key: 'key', membership: 'number' },
  ...{ identity: 'number', bank: 'bank details', licence: 'licence key', recovery: 'recovery codes' },
};
/** What the name of an item says of the thing: "point.me, ann" and "Log, point.me" are of point.me. */
export function nameIn(title: string): string {
  const parts = title.split(',').map((x) => x.replace(/\s+/g, ' ').trim());
  return parts.find((x) => /^[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}$/u.test(x)) ?? parts[0] ?? '';
}
/** "Your password for point.me", "your shed alarm code", "your Visa". */
export function theirs(kind: Kind, title: string): string {
  const noun = NOUN[kind];
  const name = nameIn(title);
  if (name === '' || name === KINDS[kind].title) return `your ${noun ?? KINDS[kind].title.toLowerCase()}`;
  const isSaid = noun === undefined || name.toLowerCase().endsWith(noun);
  // "Shed alarm code" is a name of small words, "Visa" and "KLM number" are names.
  const own = /^\p{Lu}\p{Ll}+(?: \p{Ll}+)+$/u.test(name)
    ? name.charAt(0).toLowerCase() + name.slice(1)
    : name;
  return isSaid ? `your ${own}` : `your ${noun} for ${name}`;
}

/**
 * Whoever gives a new value for a thing that has one is told so by code, whatever a model or a task says beside it: a
 * value that was not meant for it would be lost without a word (R-529). Undo puts the older one back in force. What
 * other people's words gave for it is only offered.
 */
export function tellReplaced(
  t: Tx,
  o: {
    source: Source;
    threadId: string;
    items: readonly Pick<SealedItem, 'item' | 'kind' | 'how' | 'isTheirs' | 'whose'>[];
  },
): void {
  const blocks = o.items.flatMap((s): MessageBlock[] => {
    const shown = chip(t, s.item);
    if (shown === null || (s.how !== 'version' && s.how !== 'pending')) return [];
    // The name as the stand-in in his words has it: the user can say more than the title does.
    const name = chipFits(t, s.item, o.threadId) ? `${shown.title}, ${shown.hint.user ?? ''}` : '';
    const it = theirs(s.kind, name);
    if (isOffered(s)) {
      const isMany = s.kind === 'bank' || s.kind === 'recovery';
      const other = it.replace(/^your /u, isMany ? 'other ' : 'another ');
      const text = `${giving(s.whose ?? { by: 'others' })} ${other}. I kept yours.`;
      return [{ type: 'text', text }, offer(s.item, o.source)];
    }
    const { text, receipt } = replacedLine(s, it, o.source);
    return [{ type: 'text', text }, receipt];
  });
  if (blocks.length > 0)
    t.putMessage({ role: 'bot', source: 'bot', origin: 'system', threadId: o.threadId, blocks });
}

export interface ReplacedLine {
  text: string;
  receipt: Receipt;
}
const replacedLine = (s: Pick<SealedItem, 'item' | 'how'>, it: string, source: Source): ReplacedLine => ({
  text:
    s.how === 'version'
      ? `${it.charAt(0).toUpperCase()}${it.slice(1)} was replaced.`
      : // The Mac could not open the older one, so nobody has compared them yet.
        `I kept ${it.replace(/^your /u, 'your new ')} beside the one you had.`,
  receipt: { type: 'receipt', change: 'replaced', item: s.item, ...source, lines: [] },
});
/** The same for a value that the owner took by a word, for the answer to that. */
export function usedLine(
  r: Reader,
  s: Pick<SealedItem, 'item' | 'kind' | 'how'>,
  source: Source,
): ReplacedLine {
  const shown = chip(r, s.item);
  return replacedLine(s, theirs(s.kind, `${shown?.title ?? ''}, ${shown?.hint.user ?? ''}`), source);
}

/** After an Undo of "Use this one": the owner's own holds, and the other one is offered as before. */
export function tellOwnAgain(t: Tx, o: { source: Source; threadId: string; item: string }): void {
  const shown = chip(t, o.item);
  if (shown === null) return;
  const name = chipFits(t, o.item, o.threadId) ? `${shown.title}, ${shown.hint.user ?? ''}` : '';
  const own = theirs(shown.kind, name).replace(/^your /u, 'Your own ');
  const isMany = shown.kind === 'bank' || shown.kind === 'recovery';
  const text = `${own} ${isMany ? 'hold' : 'holds'} again. The other ${isMany ? 'ones are' : 'one is'} still here.`;
  const blocks: MessageBlock[] = [{ type: 'text', text }, offer(o.item, o.source)];
  t.putMessage({ role: 'bot', source: 'bot', origin: 'system', threadId: o.threadId, blocks });
}
/** The quiet line with "Use this one". */
export const offer = (item: string, source: Source): Receipt => ({
  ...{ type: 'receipt', change: 'offered', item, ...source, lines: [] },
});

/** An item with a newer value, and where that was given. */
export interface Replaced {
  item: string;
  source: Source;
}
/** What such a line is about. Null: it is another line, or the newer value is gone again. */
export function replacedIn(r: Pick<SqlDriver, 'prepare'>, block: Receipt): Replaced | null {
  const { item, messageId, cardId } = block;
  if (block.change !== 'replaced' || item === undefined) return null;
  const source = messageId !== undefined ? { messageId } : cardId !== undefined ? { cardId } : null;
  if (source === null) return null;
  const there = r
    .prepare(
      `SELECT 1 AS n FROM vault_takes k WHERE item_id = ? AND source = ? AND NOT EXISTS (SELECT 1 FROM vault_versions v
         WHERE v.item_id = k.item_id AND v.version = k.version AND v.offered = 1)`,
    )
    .get([item, 'messageId' in source ? source.messageId : source.cardId]);
  return there === undefined ? null : { item, source };
}
