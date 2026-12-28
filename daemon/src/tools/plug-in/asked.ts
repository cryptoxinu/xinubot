import type { MessageBlock } from '@xinu/proto';
import { beganWith, isOfOwner } from '../../connections/offers.ts';
import type { Reader } from '../../engine/rows.ts';
import type { Run } from '../../engine/types.ts';
import { ownWords } from '../../memory/pass/own-words.ts';
import { ownAddressesIn, ownMessages, plainAddress } from '../../web/address-record.ts';

// Whether a bot may put a plug-in before the owner at all. Code reads it out of the owner's own words: what a page, a mail,
// a skill, an error or the bot itself says of a plug-in counts for nothing here. What is not sure is a no, and then the bot
// asks in the chat.

const PLUG_IN = /\b(?:plug[- ]?ins?|add-?ons?|extensions?|skills?)\b/i;
const BRING = /\b(?:add|install|set up|bring in|put in)\b/i;
const LOOK_FOR = /\b(?:find|get|look for|search|recommend|suggest|want|need)\b/i;
/** Whoever says one of these may mean the opposite. */
const NO = /\b(?:no|not|never|without|cannot)\b|n['’]t\b/i;

/** `namesLink`: the very link stands in the same message. */
export function asksForPlugIn(words: string, namesLink: boolean): boolean {
  if (NO.test(words)) return false;
  const isPlugIn = PLUG_IN.test(words);
  return BRING.test(words) ? isPlugIn || namesLink : isPlugIn && LOOK_FOR.test(words);
}

/** One spelling for the address of a repository, with a stroke at its end or without. */
export const plainLink = (url: string): string | null => plainAddress(url)?.href.replace(/\/+$/, '') ?? null;

const hasLink = (blocks: MessageBlock[], link: string): boolean =>
  ownAddressesIn(blocks).some((u) => plainLink(u.href) === link);

/**
 * `link`: the owner has asked for this very link, now or earlier in this talk. `kind`: the message that began this run asks
 * for a plug-in, and which one is left to the bot. An earlier message is not enough for that: what was read since could
 * choose. Null: nobody has asked.
 */
export function askedFor(r: Reader, run: Run, url: string): 'link' | 'kind' | null {
  const link = plainLink(url);
  if (link === null || !isOfOwner(run)) return null;
  const isNamed = ownMessages(r, { threadId: run.threadId }).some(
    (m) => hasLink(m, link) && asksForPlugIn(ownWords(m), true),
  );
  if (isNamed) return 'link';
  return beganWith(r, run).some((words) => asksForPlugIn(words, false)) ? 'kind' : null;
}
