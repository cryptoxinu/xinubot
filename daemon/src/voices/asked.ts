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

const CHANNEL = '(?:text|message|e-?mail|mail|answer|reply)';
const VERB = `(?:${CHANNEL}|write|tell|ask|ping|remind|thank|respond|send)`;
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
const APPROVAL = new RegExp(`\\b${MINE}`, 'iu');
const REQUIRED = new RegExp(`\\b${MINE} (?:first|(?:is |will be )?(?:needed|required))\\b`, 'iu');
const CONDITION_START =
  '(?:after|once|when|until|without|upon|pending|need|require|get|obtain|wait for|ask for|must have)';
const EXPECTS = new RegExp(`\\b(?:${CONDITION_START}|if|with)\\b`, 'iu');

function expectsApproval(request: string): boolean {
  const condition = EXPECTS.exec(request);
  return condition !== null && APPROVAL.test(request.slice(condition.index));
}

// A past receipt has its own subject and objects, including what came “with” them.
// A new condition, request or coordinated action returns to the surrounding sentence.
const RECEIVED =
  `(?:(?i:she|he|they)|${READER}) (?i:(?:(?:has|have|had|already|previously) )*` +
  `(?:received|got|gotten|obtained|had))\\b`;
const INQUIRY = new RegExp(
  `\\b(?i:ask|tell|remind)(?: ${READER})? (?i:(?:to (?:\\p{L}+ly )*\\p{L}+ )?(?:(?:whether|if|that) )?)` +
    RECEIVED,
  'gu',
);
const NEXT_RECEIPT = new RegExp(`,? (?i:and|or) (?i:whether|if) ${RECEIVED}`, 'gu');
const NEW_REQUEST = new RegExp(
  `,? (?:but|yet|however)\\b|\\b${CONDITION_START}\\b|` +
    `\\b(?:only|just|solely|strictly) with\\b|` +
    `(?:,? (?:and |or )?(?:also )?|, *|\\b)(?=(?:then|ask|tell|remind)\\b)`,
  'iu',
);
const JOIN = /[–—]|, *(?:(?:and|or) )?|\b(?:and|or) /giu;
const ACTION = new RegExp(
  `^(?:(?:also|just|\\p{L}+ly) )*(?:${VERB}|give|grant|receive|have|secure|collect|with)\\b`,
  'iu',
);
const POSSIBLE_NOUN = new RegExp(`^${CHANNEL}\\b`, 'iu');
const TAKES_OBJECT = new RegExp(
  `^(?i:${CHANNEL}) (?:${READER}|(?i:me|us|you|it))\\b|\\b\\p{L}+(?i:ing) \\p{L}`,
  'u',
);
const EARLIER_TIME = '(?:yesterday|last (?:night|week|month|year)|earlier today)';
const PAST_TIME = `(?:${EARLIER_TIME}|this morning)`;
// Match the whole item. A determiner can just as easily start a subject
// (“my assistant has …”) as an object (“my written approval for the trip”).
const DETERMINER = '(?:the|a|an|my|your|her|his|their|our|this|that)';
const HEAD = "(?!(?:is|are|has|have|had|was|were|will|can|must|needs?|to|of|for|with)\\b)[\\p{L}'-]+";
const NOUN = `${DETERMINER} (?:${HEAD} ){0,2}${HEAD}`;
const NAME = "(?-i:\\p{Lu}[\\p{L}'-]*(?: \\p{Lu}[\\p{L}'-]*)*)";
const ITEM = new RegExp(`^${NOUN}(?: (?:to|of|for) (?:${NOUN}|${NAME}))?(?: ${PAST_TIME})?$`, 'iu');
// Extra words can be a predicate before “with my approval” (“my assistant
// replies”) or after “approval for the trip” (“comes through”).
const SINGLE = `${DETERMINER} ${HEAD}`;
const approvalItem = (subject: string): RegExp =>
  new RegExp(
    `^(?:${SINGLE} (?:along |together )?with )?(?:a copy of )?${MINE}` +
      `(?: for (?:${TEXT}|${subject}))?(?: ${PAST_TIME})?$`,
    'iu',
  );
const APPROVAL_ITEM = approvalItem(NOUN);
// “This morning” can still be ahead. Allow a compound like “business trip”
// but leave a possible verb (“trip arrives”) or longer clause outside the list.
const MORNING_SUBJECT = `${SINGLE} (?!\\p{L}+(?:s|ed)\\b)${HEAD}(?= this morning$)`;
const CONDITIONAL_ITEM = approvalItem(`${SINGLE}|${NOUN}(?= ${EARLIER_TIME}$)|${MORNING_SUBJECT}`);
const PLURAL_ITEM = /^(?:\p{L}+(?:ing|ed) )?\p{L}+s$/iu;

// Only extend a receipt across a join for another object. Approval can itself
// be the subject of a condition, even with “for this reply” in between.
function objectEnd(question: string, approval: RegExp): number {
  const [list = ''] = question.split(/\bif\b/iu, 1);
  const joins = [...list.matchAll(JOIN)];
  for (const [i, join] of joins.entries()) {
    const part = list.slice(join.index + join[0].length, joins[i + 1]?.index);
    const [step = ''] = part.split(/\bbefore\b/iu, 1);
    if (/^[–—]/u.test(join[0]) || /\b(?:i|you)\b/iu.test(step)) return join.index;
    const item = step.trimEnd().replace(/^(?:(?:also|only|just|solely|strictly) )+/iu, '');
    if (APPROVAL.test(item)) {
      if (!approval.test(item)) return join.index;
      continue;
    }
    if (ITEM.test(item)) continue;
    if (join[0].startsWith(',') && PLURAL_ITEM.test(step.trimEnd()) && !ACTION.test(step)) continue;
    // “Email address” can be an object, “email her the dates” starts a new step.
    if (POSSIBLE_NOUN.test(step) && !TAKES_OBJECT.test(step)) continue;
    return join.index;
  }
  return list.length;
}

// “Ask” can govern several past receipts. Do not jump over an intervening
// instruction to reach another “if” that might belong to it.
function receiptEnd(question: string, conditional: boolean): number {
  const approval = conditional ? CONDITIONAL_ITEM : APPROVAL_ITEM;
  let from = 0;
  for (const next of question.matchAll(NEXT_RECEIPT)) {
    const end = from + objectEnd(question.slice(from, next.index), approval);
    if (end < next.index) return end;
    // In “only if you ask … and if …” the second “if” can govern the send.
    if (conditional && /\bif\b/iu.test(next[0])) return next.index;
    from = next.index + next[0].length;
  }
  return from + objectEnd(question.slice(from), approval);
}

const PAST_EVENT =
  `(?:(?:i|we|you|she|he|they) (?:\\p{L}+ed|met|spoke|left|wrote|sent) ${PAST_TIME}` +
  `|${PAST_TIME}(?:'s \\p{L}+)?|(?:the|our) (?:call|meeting)|breakfast|lunch|dinner)`;
const EARLIER = new RegExp(`^${PAST_EVENT}$`, 'iu');

function pastEvent(timing: string): boolean {
  const [clause = ''] = timing.split(NEW_REQUEST, 1);
  for (const join of clause.matchAll(JOIN)) {
    const next = clause.slice(join.index + join[0].length);
    if (/^(?:whether|if)\b/iu.test(next) || ACTION.test(next))
      return EARLIER.test(clause.slice(0, join.index).trim());
  }
  return EARLIER.test(clause.trim());
}

function approvalDeadline(objects: string, inquiry: boolean): boolean {
  const approval = APPROVAL.exec(objects);
  if (!approval) return false;
  if (REQUIRED.test(objects)) return true;

  // The scope of a deadline is wider than the receipt list. A later question
  // can contain its own verb and still share the deadline for sending.
  const rest = objects.slice(approval.index + approval[0].length);
  const times = rest.split(/\bbefore\b/iu).slice(1);
  return times.some((time) => !inquiry || !pastEvent(time));
}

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

function givesApproval(sentence: string): boolean {
  const words = sentence.replace(REFERENCE, ' ');
  const outer: string[] = [];
  let start = 0;
  for (const inquiry of words.matchAll(INQUIRY)) {
    outer.push(words.slice(start, inquiry.index));
    const from = inquiry.index + inquiry[0].length;
    const rest = words.slice(from);
    if (approvalDeadline(rest, true)) return true;
    const next = rest.search(NEW_REQUEST);
    const question = next < 0 ? rest : rest.slice(0, next);
    const conditional = outer.some((part) => EXPECTS.test(part));
    start = from + receiptEnd(question, conditional);
  }
  // Keep the condition and its subject across an intervening question or a dash.
  outer.push(words.slice(start));
  const request = outer.join(' ').replace(/\b(?:along|together) with\b/giu, 'and');
  return expectsApproval(request) || approvalDeadline(request, false) || givesDecision(request);
}

function givesDecision(words: string): boolean {
  const giving = GIVING.exec(words);
  if (giving === null) return false;
  // A contrast or a change of subject ends a request to the reader. “My dates” keeps the same subject.
  const rest = words.slice(giving.index + giving[0].length);
  return rest.split(/[–—]|\s-+\s|\b(?:but|yet|however|i|me to|let me)\b/iu).some(ownerDecision);
}

// A prerequisite can be a separate sentence, without repeating what needs checking.
const BEFORE_SEND =
  `\\bbefore (?:${TEXT}|they|we|you|anything|this|that) (?:(?:can|may|will) )?` +
  `(?:go(?:es)?|leaves?|(?:is|are|gets?|be) sent|sends|${VERB})\\b`;
const LOOKS = [
  BEFORE_SEND,
  '\\bbefore (?:sending|replying|responding)\\b',
  `\\bshow me (?:${TEXT}|first|before|what you)\\b`,
  `\\bshow ${TEXT} to me\\b`,
  '\\blet me (?:first )?(?:see|look|check|read|review|approve)\\b',
  `\\bi(?:'d| would|'ll| will)? (?:want|need|like) to (?:first )?(?:see|look at|check|read|review|approve) ${TEXT}\\b`,
  '\\b(?:check with me|ask me (?:first|before)|run (?:it|this|them) (?:by|past) me|for my (?:ok|okay|approval|review))\\b',
  `${CONDITION}(?:approved?|confirm(?:ed)?|review(?:ed)?|sign(?:ed)?[- ]off|check(?:ed)?|read|seen?|agreed?)\\b`,
  '\\b(?:only|just) (?:a |the )?draft\\b|\\bdraft only\\b',
].map((form) => new RegExp(form, 'iu'));

const literal = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const spaced = (s: string): string => s.replaceAll(/[^\S\n]+/g, ' ');
const straight = (s: string): string => s.replaceAll(/[\u2018\u2019]/g, "'");
const SENTENCE_END = /[.!?;]+(?=\s|$)|\n+/;
const sentencesOf = (said: string): string[] =>
  said
    .split(SENTENCE_END)
    .map((s) => s.trim())
    .filter((s) => s !== '');
const NEXT = new RegExp(
  '(?<=: ""),?\\s+|' +
    `(?:,|\\s-+)\\s*(?=(?:${FILLER} )*(?:${VERB}|${CHANGE}|${NOT})\\b)|\\s+(?=(?:and|but|then|so|or) (?:${FILLER} )*(?:${VERB}|${CHANGE}|${NOT})\\b)`,
  'iu',
);
const clausesOf = (sentence: string): string[] => sentence.split(NEXT).map((c) => c.trim());
// Only a named field or the position of the body just after the address
// (and optional subject) identifies dictation. A colon also introduces instructions.
// A possessive can precede a time as well as a word. A new opening
// quote (including a straight one after a space) cannot end this field.
const DOUBLE_QUOTED = /"[^"“”«»\n]*"|“[^"“”«»\n]*”|«[^"“”«»\n]*»/u;
const POSSESSIVE = /(?<=[sS])['’](?= [\p{L}\p{N}])/gu;
const SINGLE_TEXT = String.raw`(?:[^'‘’\n]|(?<=\p{L})['’](?=\p{L})|${POSSESSIVE.source})*`;
const QUOTED = new RegExp(
  `(?:${DOUBLE_QUOTED.source}|(?:‘${SINGLE_TEXT}’|'${SINGLE_TEXT}(?<! )')(?![\\p{L}\\p{N}]))`,
  'u',
);
const DICTATED = new RegExp(`: *${QUOTED.source}`, 'gu');
const FIELD = / (?:saying|(?:(?:with|and) )?(?:the )?(?:subject|body|text|message))$/iu;
// Only a closed quote or a single token gives the subject an unambiguous
// end before a second colon. Extra words can introduce instructions.
const PLAIN_TITLE = /[\p{L}\p{N}][\p{L}\p{N}.’'-]*/u;
const SUBJECT = ' (?:with )?(?:the )?subject: *';
const SUBJECT_FIELD = new RegExp(`${SUBJECT}(?:${QUOTED.source}|${PLAIN_TITLE.source})$`, 'iu');
// A named body supplies its own boundary. Leave the entire subject
// in the request so any condition before the body still applies.
const SUBJECT_AND_BODY = new RegExp(
  `${SUBJECT}(?:${QUOTED.source}|[\\p{L}\\p{N}][^:"“”«»]*)(?:, *(?:and )?| and )(?:the )?(?:body|text|message)$`,
  'iu',
);
const ADDRESS = /^(?:(?i:to) )?(?:[^\s,:]+@[^\s,:]+|[\p{L}'-]+(?: \p{Lu}[\p{L}'-]*)?)$/u;
function namesField(line: string): boolean {
  const request = REQUEST.exec(line);
  if (!request) return false;
  const lead = line.slice(request[0].length).trim();
  if (/\bwith (?:the )?subject$/iu.test(lead)) return true;
  const address = lead.replace(SUBJECT_AND_BODY, '').replace(FIELD, '').replace(SUBJECT_FIELD, '');
  return ADDRESS.test(address);
}

// A close after punctuation settles the whole field. If the last mark
// could itself be possessive (“'Thanks' wait. Check the clients' schedule”),
// prefer the first possible close unless a later one starts a cancellation.
const cancels = (rest: string): boolean => NO.test(rest.trimStart().split(SENTENCE_END, 1)[0] ?? '');
function afterField(quoted: string, following: string): string {
  if (!/[sS]['’]$/u.test(quoted) || cancels(following)) return '';
  let first: string | undefined;
  for (const mark of quoted.matchAll(POSSESSIVE)) {
    const rest = quoted.slice(mark.index + 1);
    if (cancels(rest)) return rest;
    first ??= rest;
  }
  return first ?? '';
}

// A dictated field can span sentences. Hide it before splitting the owner's
// instructions. The placeholder links a body to its subject and starts a new
// clause for any instruction after the closing quote, even without punctuation.
function outsideFields(said: string): string {
  let start = 0;
  let prefix = '';
  const outside = spaced(said).replace(DICTATED, (quoted: string, at: number, words: string) => {
    const line = (prefix + words.slice(start, at)).split(SENTENCE_END).at(-1)?.trim() ?? '';
    start = at + quoted.length;
    const field = namesField(straight(line)) ? ': ""' + afterField(quoted, words.slice(start)) : quoted;
    prefix = line + field;
    return field;
  });
  return straight(outside);
}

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
  for (const sentence of sentencesOf(outsideFields(said))) {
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
  for (const clause of sentencesOf(straight(spaced(said))).flatMap(clausesOf)) {
    if (NO.test(clause) || KEEP.test(clause)) asked = false;
    else if (REWRITE.test(clause)) asked = true;
    else {
      const how = MAKE.exec(clause)?.[1];
      if (how !== undefined && aboutStyle(how) === how) asked = true;
    }
  }
  return asked;
}
