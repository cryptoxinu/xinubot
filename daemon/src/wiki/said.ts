import type { OwnerWords } from '../memory/pass/capture.ts';
import type { Tx } from '../store/index.ts';
import { type OwnParts, addWords, isOpenMessage, labelsOf, pagesNamed, reads } from './own.ts';
import { saidToWiki } from './talk.ts';

/**
 * What the owner has said about somebody or something that has a page, in their own words and in a talk that is not private
 * (rule 32). Memory hands it over with the transaction of its own reading. It begins no page.
 */
export function keepSaid(p: OwnParts, t: Tx, m: OwnerWords): void {
  const { messageId, space, words, at } = m;
  if (!reads(t, space, 'said') || saidToWiki(words) !== null || !isOpenMessage(t, messageId, space)) return;
  const pages = pagesNamed(p, t, space, words);
  if (pages.length === 0) return;
  const told = { title: null, text: words, labels: labelsOf(space), message: messageId, at };
  addWords(
    p,
    t,
    space,
    told,
    pages.map((x) => x.id),
  );
}
