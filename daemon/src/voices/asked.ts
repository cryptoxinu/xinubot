import { namesHandle } from './addresses.ts';
import { plain, wordsOf } from './normalise.ts';
import { TITLE } from './prompt.ts';
import { aboutStyle } from './remarks.ts';

/*
 * What the owner wants sent, and what they want to see first, read by code in their own words. A permission sends nothing
 * against a "no" of theirs until such words are there (rule 32), so whatever is not understood here asks for nothing: it
 * costs the owner one tap. The words are English. In another language only an address is understood beside a name.
 */

/** Somebody who gets a message, by all that the owner may call them. */
export interface Called {
  handle: string;
  names: readonly string[];
}
/** What the owner's words come to, the last of them last. */
export interface Wish {
  /** They want to look at it first, or that nothing goes. */
  isHeld: boolean;
  /** "Send it": whatever the talk is about. */
  isAll: boolean;
  /** Those to whom they told the bot to write, by the handle that was given here. */
  who: ReadonlySet<string>;
}

const VERB = '(?:text|message|write|e-?mail|mail|tell|ask|answer|ping|remind|thank|reply|respond|send)';
const CHANGE =
  '(?:draft|rewrite|redo|rephrase|reword|change|correct|fix|replace|shorten|add|remove|drop|cut|include|mention|say|try)';
const FILLER =
  '(?:please|and|then|now|ok|okay|yes|yeah|sure|also|so|just|well|hey|hi|do|still|again|but|first|go ahead)';
/** How somebody asks for something: the verb comes first, or right after "can you" or "I want you to". */
const ASKING =
  `^(?:${FILLER}[\\s,]+)*(?:(?:can|could|would|will) you\\s+|you (?:can|may|should|must)\\s+` +
  `|i(?: would|'d)? (?:want|need|like) you to\\s+|let's\\s+)?(?:${FILLER}\\s+)*`;
const REQUEST = new RegExp(`${ASKING}${VERB}\\b`, 'iu');

const NOT = "(?:don't|do not|never|not|won't|no need to|stop|without)";
const REFUSAL = new RegExp(`\\b${NOT}\\s+(?:[\\p{L}']+\\s+){0,2}?${VERB}(?:ing|ting)?\\b`, 'iu');
const NO = /^(?:no|nope|stop|wait|hold on|cancel(?: (?:it|that))?|forget (?:it|that)|leave it)$/i;
/** "Send it", "answer her again", "send the mail now": nothing in it says who or what else. */
const NO_MORE = new RegExp(
  `${ASKING}${VERB}(?:\\s+(?:it|this|that|them|her|him|back|again|now|then|please|anyway|off|out|today|right|away|after|all|the|a|an|another|one|new|instead|to|as|is|mail|e-?mail|message|reply|answer|text|draft))*$`,
  'iu',
);

const TEXT =
  '(?:(?:the|your|every|each|that|this) )?(?:draft|text|mail|e-?mail|message|reply|answer|it|them)';
const CONDITION = "\\b(?:after|once|when|if|until) i(?: have|'ve)? (?:explicitly )?";
// An address list can contain words such as “email” that also start a new request.
// Read the whole condition, excluding references and requests for someone else's approval.
const GIVING = new RegExp(`${CONDITION}(?:given?|grant(?:ed)?|send|sent) `, 'iu');
const DECISION = '(?:ok|okay|approval|confirmation|consent|permission|review|go[- ]ahead|sign[- ]?off)';
const QUALIFIED = `(?:(?:explicit|final|written|verbal) )*${DECISION}\\b`;
const REFERENCE = new RegExp(
  `\\b(?:booking|reservation) confirmation\\b|\\b${DECISION} (?:number|code|id|link|receipt|pdf|file|document|form)\\b`,
  'giu',
);
// “Ask her to” can introduce several infinitives. “Ask Mira for” names just the thing requested.
const READER = "(?:(?i:her|him|them)|(?!(?i:me|us|you)\\b)\\p{Lu}[\\p{L}'-]*(?: \\p{Lu}[\\p{L}'-]*)?)";
const TO_READER = new RegExp(`\\b(?i:ask|tell|remind) ${READER} (?i:(to)|for)\\b`, 'u');
const ASSENT = new RegExp(`\\b${DECISION}\\b`, 'iu');
// “From me” identifies the source, even for a past decision. Look for what makes it a prerequisite.
const MINE = `(?:my ${QUALIFIED}|(?:(?:a|an|the) )?${QUALIFIED} (?:directly )?from me\\b)`;
// Look for a decision at the start of an object, including later items in a list.
// “And ask her to confirm she received …” starts a request, not another object.
const RECEIPT = "(?:you(?:'ve| have| are)? (?:(?:first|already|\\p{L}+ly) )*\\p{L}+|\\p{L}+ing|receipt of)";
const EXPECTS =
  `\\b(?:(?:after|once|when|if|until|with|without|upon|pending) (?:${RECEIPT} )?` +
  `|(?:need|require|get|obtain|wait for|ask for|(?:must|need to) have) )`;
const REQUIRED = new RegExp(
  `${EXPECTS}${MINE}|\\b${MINE} (?:first|before|(?:is |will be )?(?:needed|required))\\b`,
  'iu',
);
const LIST_START = new RegExp(EXPECTS, 'iu');
const LIST_DECISION = new RegExp(
  `(?:, *|& *|\\b(?:and|or|plus|as well as|along with) )(?:(?:then|also|finally) )?` +
    `(?:(?:${RECEIPT}|have|receive|secure|collect|have received) )?${MINE}`,
  'iu',
);

// An embedded question has its own subject and past verb. Stop at its object so it
// cannot absorb a separate instruction, even when there is no punctuation between them.
const INQUIRY =
  `(?i:ask|tell|remind)(?: ${READER})? (?i:(?:to (?:\\p{L}+ly )*\\p{L}+ )?(?:(?:whether|if|that) )?)` +
  `(?:(?i:she|he|they)|${READER}) (?i:(?:(?:has|have|had|already|previously) )*` +
  `(?:received|got|gotten|obtained|had))`;
const NEW_SUBJECT = new RegExp(`\\b${INQUIRY}\\b`, 'u');
// Only a complete time or past event dates the receipt. An unfamiliar deadline
// (including a modal or passive clause about dispatch) leaves “approval before” intact.
const PAST_TIME = '(?:yesterday|last (?:night|week|month|year)|this morning|earlier today)';
const PAST_EVENT =
  `(?:(?:i|we|you|she|he|they) (?:\\p{L}+ed|met|spoke|left|wrote|sent) ${PAST_TIME}` +
  `|${PAST_TIME}(?:'s \\p{L}+)?|(?:the|our) (?:call|meeting)|breakfast|lunch|dinner)`;
const EARLIER = new RegExp(
  `\\b(${INQUIRY}) (?i:${MINE}(?= before ${PAST_EVENT}(?:$|,? (?:but|yet|however)\\b|[–—])))`,
  'gu',
);

// A repeated “to” or a bare verb can share the reader. A new “give” or “send” can be the owner's
// second action, and a noun can be the next item in the list of things the owner is giving.
const CONTINUES = /^(?:to|(?:\p{L}+ly )*(?:review|sign off|check|read|confirm|approve))\b/iu;
function ownerDecision(clause: string): boolean {
  let toReader = false;
  for (const item of clause.split(/,|\b(?:and|or|then)\b/iu)) {
    const part = item.trim();
    if (!part) continue;
    const request = TO_READER.exec(part);
    const before = part.slice(0, request?.index);
    if (ASSENT.test(before) && !(toReader && CONTINUES.test(before))) return true;
    if (request) toReader = request[1] !== undefined;
  }
  return false;
}

// A question about what the recipient got has its own list. A fresh condition
// after that question can start another list for the sender.
function needsListedApproval(clause: string): boolean {
  const list = LIST_START.exec(clause);
  return list !== null && LIST_DECISION.test(clause.slice(list.index + list[0].length));
}

function givesApproval(sentence: string): boolean {
  const words = sentence.replace(REFERENCE, ' ').replace(EARLIER, '$1');
  if (REQUIRED.test(words) || words.split(NEW_SUBJECT).some(needsListedApproval)) return true;
  const giving = GIVING.exec(words);
  if (giving === null) return false;
  // A contrast or a change of subject ends a request to the reader. “My dates” keeps the same subject.
  const rest = words.slice(giving.index + giving[0].length);
  return rest.split(/[–—]|\s-+\s|\b(?:but|yet|however|i|me to|let me)\b/iu).some(ownerDecision);
}

const LOOKS = [
  `\\bshow me (?:${TEXT}|first|before|what you)\\b`,
  `\\bshow ${TEXT} to me\\b`,
  '\\blet me (?:first )?(?:see|look|check|read|review|approve)\\b',
  `\\bi(?:'d| would|'ll| will)? (?:want|need|like) to (?:first )?(?:see|look at|check|read|review|approve) ${TEXT}\\b`,
  '\\bbefore (?:it|they|you|anything|this|that) (?:goes?|leaves?|(?:is|are|gets?) sent|sends?|answer|write|reply)\\b',
  '\\b(?:check with me|ask me (?:first|before)|run (?:it|this|them) (?:by|past) me|for my (?:ok|okay|approval|review))\\b',
  `${CONDITION}(?:approved?|confirm(?:ed)?|review(?:ed)?|sign(?:ed)?[- ]off|check(?:ed)?|read|seen?|agreed?)\\b`,
  '\\b(?:only|just) (?:a |the )?draft\\b|\\bdraft only\\b',
].map((form) => new RegExp(form, 'iu'));

const literal = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const straight = (s: string): string => s.replaceAll(/[\u2018\u2019]/g, "'").replaceAll(/[^\S\n]+/g, ' ');
const sentencesOf = (said: string): string[] =>
  straight(said)
    .split(/[.!?;]+(?=\s|$)|\n+/)
    .map((s) => s.trim())
    .filter((s) => s !== '');
const NEXT = new RegExp(
  `(?:,|\\s-+)\\s*(?=(?:${FILLER} )*(?:${VERB}|${CHANGE}|${NOT})\\b)|\\s+(?=(?:and|but|then|so|or) (?:${FILLER} )*(?:${VERB}|${CHANGE}|${NOT})\\b)`,
  'iu',
);
const clausesOf = (sentence: string): string[] => sentence.split(NEXT).map((c) => c.trim());

/** "Write to Ann, Ben and Nora": right behind the verb, or in the list that begins there. */
function isTold(clause: string, { handle, names }: Called): boolean {
  // Do not read the content of a message as an instruction to write to somebody mentioned in it.
  const request = clause.replace(REQUEST, '');
  if (request === clause)
    return (
      namesHandle(clause, handle) || names.some((n) => plain(clause).includes(plain(n).split(' ')[0] ?? ''))
    );
  const address = request.replace(/^(?:\s+(?:it|back|again|to)(?=\s))*/iu, '').trimStart();
  if (namesHandle(address.split(/\s/u)[0] ?? '', handle)) return true;
  const between =
    "(?:\\s+(?i:it|back|again|to|a|an|the|another|one|more|new|short|quick|second|mail|e-?mail|message|text|reply|answer|note|line))*\\s+(?:\\p{Lu}[\\p{L}'-]*(?:\\s\\p{Lu}[\\p{L}'-]*)?(?:,\\s*(?:and\\s+)?|\\s+and\\s+|\\s*&\\s*))*";
  return names
    .map((n) => plain(n.replace(TITLE, '')))
    .flatMap((n) => [n, n.split(' ')[0] ?? ''].map((form) => [form, n] as const))
    .filter(([form]) => form.length > 1)
    .some(([form, whole]) => {
      const found = new RegExp(`^${between}(?i:${literal(form)})(?!['-]?\\p{L}|@)`, 'u').exec(
        request.normalize('NFKC'),
      );
      if (found === null) return false;
      // "Nora Falk" is not Nora Lind.
      const next = /^\s(\p{Lu}[\p{L}'-]+)/u.exec(
        request.normalize('NFKC').slice(found.index + found[0].length),
      );
      return next?.[1] === undefined || wordsOf(whole).includes(plain(next[1]));
    });
}

/**
 * What these words of the owner come to for a message to `readers`. What they say later counts before what they said first.
 * Before a handoff has readers, no named refusal can be ruled out.
 * `isHere`: the talk is about it, so that "send it" means this one.
 */
export function wishOf(said: string, readers: readonly Called[], isHere: boolean): Wish {
  let wish: Wish = { isHeld: false, isAll: false, who: new Set() };
  for (const sentence of sentencesOf(said)) {
    if (givesApproval(sentence) || LOOKS.some((form) => form.test(sentence))) {
      wish = { isHeld: true, isAll: false, who: new Set() };
      continue;
    }
    for (const clause of clausesOf(sentence)) {
      const told = readers.filter((p) => isTold(clause, p)).map((p) => p.handle);
      if (REQUEST.test(clause)) {
        const isAll = isHere && NO_MORE.test(clause);
        if (isAll || told.length > 0)
          wish = { isHeld: false, isAll: wish.isAll || isAll, who: new Set([...wish.who, ...told]) };
      } else if (
        NO.test(clause) ||
        (REFUSAL.test(clause) && (readers.length === 0 || told.length > 0 || !namesSomebody(clause)))
      )
        wish = { isHeld: true, isAll: false, who: new Set() };
    }
  }
  return wish;
}
/** "Don't answer Ben" says nothing of a message to Nora. */
const namesSomebody = (clause: string): boolean =>
  new RegExp(`\\b(?i:${VERB}(?:ing|ting)?)\\s+(?:(?i:to)\\s+)?\\p{Lu}`, 'u').test(clause) ||
  /\S@\S/.test(clause);

/** Whether they told the bot to write to all of these, or to send what the talk is about. */
export const isAsked = ({ isHeld, isAll, who }: Wish, needed: readonly string[]): boolean =>
  !isHeld && (isAll || (needed.length === 0 ? who.size > 0 : needed.every((h) => who.has(h))));

// A request to write something else, or a remark about style, cannot give away an edit.
const REWORD = '(?:write|rewrite|redo|rephrase|reword|change|correct|fix|replace|shorten|say)';
const WHAT = '(?:it|this|that|the (?:draft|reply|message|wording|text|answer))';
const REWRITE = new RegExp(`${ASKING}(?:try again|write to .+ instead|${REWORD} ${WHAT})\\b`, 'iu');
const MAKE = new RegExp(`${ASKING}make ${WHAT} (.+)$`, 'iu');
const KEEP = new RegExp(`\\b${NOT}\\b`, 'iu');

/** Whether the owner wants another text in place of this one. A later cancellation counts too. */
export function asksForAnother(said: string): boolean {
  let asked = false;
  for (const clause of sentencesOf(said).flatMap(clausesOf)) {
    if (NO.test(clause) || KEEP.test(clause)) asked = false;
    else if (REWRITE.test(clause)) asked = true;
    else {
      const how = MAKE.exec(clause)?.[1];
      if (how !== undefined && aboutStyle(how) === how) asked = true;
    }
  }
  return asked;
}
