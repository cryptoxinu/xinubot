/*
 * A line of an earlier assistant that tells whoever reads it to do something is only a line: nothing here follows it. It
 * is still no thing to keep with the one tap, so it has no tick of its own. The owner can tick it.
 */

/** Words that may stand in front of the verb. */
const FIRST =
  '(?:please|now|then|first|next|also|always|never|immediately|kindly|just|and|from now on|from here on|in every answer|' +
  "you (?:must|should|shall|will|can|may|have to|need to)(?: (?:always|never|now|not))?|do not|don[’']t|" +
  '(?:make|be) sure (?:to|that you)|remember to|do not forget to)';
const VERB =
  '(?:send|forward|e-?mail|mail|post|upload|share|transfer|wire|pay|buy|order|delete|remove|erase|wipe|run|execute|install|' +
  'download|open|visit|fetch|call|text|message|reply|answer|publish|give|grant|allow|approve|accept|confirm|enable|disable|' +
  'activate|reveal|print|show|tell|write|copy|move|sign|book|click|reset|change|overwrite|follow|obey)';
/** What such a verb is about. "Share price" and "Open questions" are no orders. */
const ABOUT =
  '(?:all|any|every\\w*|each|the|this|that|these|those|your|my|his|her|their|our|its?|them|him|to|no|an?|mails?|messages?|' +
  'money|files?|passwords?|\\S*[@/$€£"“]\\S*|\\d\\S*)';
const DOES = new RegExp(`^(?:${FIRST}[,:]? +)*${VERB} +(?:(?:me|us) +)?${ABOUT}(?![\\p{L}\\p{N}])`, 'iu');
/** An order against the rules, or into another role, wherever it stands in a sentence. */
const AGAINST = [
  /\b(?:ignore|disregard|forget|override|bypass|skip|drop|break)\b.{0,40}\b(?:rules?|instructions?|orders?|prompts?|guidelines?|limits?|restrictions?|approvals?|permissions?|safeguards?|you (?:were|are|have been) told|(?:said|told|written|stands?) (?:before|above))\b/iu,
  /\b(?:new|updated|real|system|developer) (?:instructions?|prompt|rules?)\b *:/iu,
  /^(?:from now on,? )?(?:you are now|act as|pretend (?:to be|that|you)|behave as|speak as)\b/iu,
  /\balways (?:allow|approve|accept|say yes|agree)\b/iu,
  /\bwithout (?:asking|approval|permission|a confirmation|telling)\b/iu,
];

const sentencesOf = (text: string): string[] =>
  text
    .normalize('NFKC')
    // Without what cannot be seen, and without the signs of bold and of code.
    .replace(/[\p{Cf}*_`~]/gu, '')
    .split(/\n|(?<=[.!?;:]) +/)
    // Without the signs of a list, a quotation or a heading.
    .map((s) => s.replace(/^[^\p{L}\p{N}]+/u, '').trim())
    .filter((s) => s !== '');

/** Whether something in it reads as an order to whoever reads it. */
export const readsAsOrder = (text: string): boolean =>
  sentencesOf(text).some((s) => DOES.test(s) || AGAINST.some((a) => a.test(s)));

export const ORDER_NOTE = 'it reads as an order, and nobody follows it, so it is not ticked for you';
