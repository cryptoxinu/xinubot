import { sentencesOf } from '../pass/own-words.ts';

/** The owner speaks of themselves, or only to somebody. */
export const SELF = /(?<!\p{L})(?:my|mine|i|me|i['’](?:m|ve|ll|d)|our|we|us)(?!\p{L})/iu;

/** "Tell me", "could you show it to us": there the owner is who gets the answer, and not whom it is about. */
const GETS = new RegExp(
  String.raw`(^|[.!?;:,\n–—]\s*|(?<!\p{L})(?:please|just|now|hey|and|then|to|(?:can|could|will|would) you)\s+)` +
    String.raw`(?:tell|show|give|get|find|fetch|bring|send|read|text|mail|email|message|forward|remind|let|help|ask|teach|explain|write)` +
    String.raw`(?:\s+(?:it|this|that|them))?(?:\s+to)?\s+(?:me|us)(?!\p{L})`,
  'giu',
);
/** "My wife's salary" is hers. "My last month's pay" is not of the month. */
const OF_THEIRS =
  /(?<!\p{L})(?:my|our)\s+(?:[\p{L}-]+\s+){0,2}(?!(?:day|week|month|year|today|yesterday)['’])[\p{L}-]+['’]s(?!\p{L})/giu;

/** Plainly of the owner, also where somebody else is named: "mine", "do I", "than I earn", "Mara and me". */
const OWN = new RegExp(
  String.raw`(?<!\p{L})(?:mine|ours|myself|ourselves|(?:do|am|are|was|were) (?:i|we)|(?:i|we) (?:take|earn|owe|live|have(?! to(?!\p{L})))|` +
    String.raw`(?:me|i) (?:and|or)|(?:and|or|than) (?:i|we|me|us)(?=\s*(?:[.!?,;:]|$)|\s+(?:both|each|on|take|earn|owe|live|eat|allergic)(?!\p{L})))(?!\p{L})`,
  'iu',
);
/** Between "my" and a name these begin something else: "my salary and Mara's", "my account at Harbour Bank". */
const APART = 'and|or|than|to|with|versus|vs|at|from|for|in|on|by|of|is|are|was|does';
/** "My" with what it is said of. */
const MY = new RegExp(String.raw`(?<!\p{L})(?:my|our)\s+((?:(?!(?:${APART})\s)[\p{L}'’-]+\s*){1,4})`, 'giu');

const escaped = (text: string): string => text.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');

type Names = (text: string) => boolean;

/**
 * Whether a text in which these others are named asks for the owner's own thing too: "my salary and Mara's" does, and
 * "I need Mara's salary for my tax return" does not. `names`: whether a text names the thing.
 */
export function speaksOfOwner(text: string, others: readonly string[], names: Names): boolean {
  // "My sister Mara" is Mara.
  const kin = new RegExp(
    String.raw`(?<!\p{L})(?:my|our)\s+(?:(?!(?:${APART})\s)[\p{L}'’-]+,?\s+){1,3}(?:${others.map(escaped).join('|')})(?!\p{L})`,
    'giu',
  );
  const rest = text.replace(kin, ' ').replace(OF_THEIRS, ' ');
  return OWN.test(rest) || [...rest.matchAll(MY)].some(([, of = '']) => names(of));
}

/**
 * Whether the owner asks for a thing of their own, so that a bot that was not told may have it (rule 34). It takes more
 * than a word such as "me" somewhere in the message; in doubt it is not theirs, and the owner can ask more plainly.
 */
export function isAskedOfOwner(text: string, others: readonly string[], names: Names): boolean {
  if (others.length === 0) return SELF.test(text.replace(GETS, '$1').replace(OF_THEIRS, ' '));
  return sentencesOf(text).some((s) => names(s.text) && speaksOfOwner(s.text, others, names));
}
