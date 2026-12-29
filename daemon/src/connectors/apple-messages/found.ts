import type { HelperParams, TextMessage } from '@xinu/proto';
import type { Account } from '../../connections/types.ts';
import type { Under } from '../shared/account-work.ts';
import type { MaskSecrets } from '../shared/mask.ts';
import type { TextConnector } from './connector.ts';

type Asked = HelperParams['apple.messages.search'];
/** As many as Xinu Host gives at once, and so many times it is asked for more. */
const A_LOOK = 50;
const MOST_LOOKS = 10;

/** Letters without their marks, in one width and case, as Xinu Host compares them (`TextStore.folded`). */
const folded = (s: string): string =>
  s.normalize('NFKD').replaceAll(/\p{M}/gu, '').replaceAll('\u2019', "'").toLowerCase();

/**
 * The newest texts with every word that is asked for, in what a bot may read of them: a text answers for the words that are
 * shown and for no other, and looks like any that has not the word. So Xinu Host is asked for more until there are enough.
 */
export async function found(
  { texts, mask }: { texts: TextConnector; mask: MaskSecrets },
  a: Account,
  asked: Asked,
  under: Under,
): Promise<{ messages: TextMessage[]; lookedBackTo?: number }> {
  const words = folded(asked.text).split(/\s+/).filter(Boolean);
  const isShown = ({ text }: TextMessage): boolean => {
    const shown = mask(text).text;
    if (shown === text) return true;
    const said = folded(shown);
    return words.every((w) => said.includes(w));
  };
  const seen = new Set<string>();
  const messages: TextMessage[] = [];
  let { before } = asked;
  for (let look = 0; look < MOST_LOOKS; look += 1) {
    const said = await texts.ask(
      a,
      'apple.messages.search',
      { ...asked, limit: A_LOOK, ...(before === undefined ? {} : { before }) },
      under,
    );
    const more = said.messages.filter((m) => !seen.has(m.id));
    for (const m of more) seen.add(m.id);
    messages.push(...more.filter(isShown));
    if (messages.length >= asked.limit) return { messages: messages.slice(0, asked.limit) };
    if (said.lookedBackTo !== undefined) return { messages, lookedBackTo: said.lookedBackTo };
    const oldest = more.at(-1);
    if (oldest === undefined || said.messages.length < A_LOOK) return { messages };
    // Two can be of one moment, so that moment is asked for again.
    before = oldest.at + 1;
  }
  return before === undefined ? { messages } : { messages, lookedBackTo: before };
}
