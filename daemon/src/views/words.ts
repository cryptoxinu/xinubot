/** What is taken out of a text of a bot: marks that no app draws, and characters that change what is seen. */

// Controls, and characters that have no width or turn the direction of a text. The joiners of an emoji and of Persian
// and Hindi words stay, and so do the letters of a flag.
const HIDDEN =
  /(?!\p{Join_Control}|[\u0600-\u0605\u06dd\u{e0020}-\u{e007f}\n\t])[\p{Cc}\p{Cf}\u2028\u2029]/gu;
const REFUSED =
  /<\/?(script|img|iframe|svg|style|object|embed|link|meta|form|input|button|video|audio|base|html|body|canvas|template)\b/i;
const SIMPLE =
  /<\/?(b|strong|i|em|u|s|p|span|div|small|h[1-6]|ul|ol|li|code|pre|a|sub|sup|mark|font|center|table|tr|t[dh]|tbody|thead)(\s[^<>]*)?\/?>/gi;

/** The text as it is drawn, or null when it holds something that no mending makes plain. `lines` may have line ends. */
export function cleaned(text: string, lines: boolean): string | null {
  if (REFUSED.test(text)) return null;
  const plain = text
    .replace(HIDDEN, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(SIMPLE, '')
    .replace(/!?\[([^\]\n]{1,200})\]\((\S{1,500}?)\)/g, (_, said: string, where: string) =>
      said === where ? said : `${said} (${where})`,
    )
    .replace(/\*\*(\S(?:[^*\n]*\S)?)\*\*/g, '$1')
    .replace(/(?<![\p{L}\p{N}_])__(\S(?:[^_\n]*\S)?)__(?![\p{L}\p{N}_])/gu, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/^#{1,6}\s+/gm, '');
  if (lines) return plain.replace(/\n{3,}/g, '\n\n');
  return /[\n\t]/.test(plain) ? plain.replace(/\s*[\n\t]\s*/g, ' ').trim() : plain;
}

const AGE = String.raw`(\d+|an?|a few|some)\s+(seconds?|minutes?|mins?|hours?|days?)`;
const READ = String.raw`(last\s+)?(updated|refreshed|read|checked|loaded|synced|fetched)`;
const THINGS = String.raw`((this|the|these|all|my)\s+)?(view|page|card|data|prices?|numbers?|figures?|values?|it)`;
/** An age or a time of reading. The head of a view shows both, made by code from one stamp (rule 14). */
const AGES = new RegExp(
  String.raw`^(${THINGS}\s+(is|are|was|were)\s+)?((about|now)\s+)?(${READ}\s+(at\s+)?(${AGE}|just|\d).*|(as\s+of|status|stand)\s+(\d|now|today\b.{0,8}$).{0,24}|${AGE}\s+old|just\s+now)[.!]?$`,
  'i',
);
const CLOCK = /^(at\s+)?\d{1,2}[:.]\d\d(\s?(am|pm))?$/i;
/** The words of the note for a part that was left out, and those of the check (rule 10). */
const FAULTS =
  /\b(is|are|am|['’]m) (still )?checking (it|this|that|them)\b|\bdid(n['’]t| not) add up[.!]?$|\b(validator|send_card|view check)\b|\bblocks(\[\d+\]|\.\w+[.[])|\b(no_such_\w+|no_numbers|mixed_(units|zones)|going_round|unknown_(field|kind)|wrong_type|not_one_of|two_copies)\b/i;

/** Says the time the view was read, or its age. A bare clock counts only in the head of a view. */
export const isAge = (text: string, head = false): boolean =>
  AGES.test(text.trim()) || (head && CLOCK.test(text.trim()));
export const isFaultTalk = (text: string): boolean => FAULTS.test(text.trim());

/** The text without the sentences that are for code to say. */
export function withoutCodeTalk(text: string): string {
  const parts = text.match(/[^.!?\n]+(?:[.!?](?=\S)[^.!?\n]*)*(?:[.!?]+|\n|$)\s*/g) ?? [text];
  const kept = parts.filter((s) => !isAge(s) && !isFaultTalk(s));
  return kept.length === parts.length ? text : kept.join('').trim();
}
