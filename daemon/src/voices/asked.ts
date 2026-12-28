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

const VERB = `(?:text|message|e-?mail|mail|answer|reply|write|tell|ask|ping|remind|thank|respond|send)`;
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
/** "Don't bother Ben": they are left alone, whatever the verb. */
const TOLD_NOT = new RegExp(`^(?:${FILLER}[\\s,]+)*${NOT}\\b`, 'iu');
const NO = /^(?:no|nope|stop|wait|hold on|cancel(?: (?:it|that))?|forget (?:it|that)|leave it)$/i;
/** "Send it", "answer her again", "send the mail now": nothing in it says who or what else. */
const NO_MORE = new RegExp(
  `${ASKING}${VERB}(?:\\s+(?:it|this|that|them|her|him|back|again|now|then|please|anyway|off|out|today|right|away|after|all|the|a|an|another|one|new|instead|to|as|is|mail|e-?mail|message|reply|answer|text|draft))*$`,
  'iu',
);

/*
 * One rule keeps a permission from sending against the owner: a request has to be surely understood as a plain one. A word
 * that can put a condition, a delay or a decision of theirs on the send holds it, whatever the sentence turns out to mean.
 * Do not teach this file one more sentence. A hold costs a tap, and a wrong send cannot be taken back.
 */
const CONDITION =
  /\b(?:if|unless|until|till|before|beforehand|after|afterwards|once|when|whenever|while|only|solely|strictly|without|except|pending|provided|depending|upon|first|later|not yet|(?:as|so) (?:soon|long) as|in case|subject to|on condition|wait(?:s|ing)?|hold (?:off|on|it|this|that|back))\b/iu;
const DECISION =
  /\b(?:approv\p{L}*|consent\p{L}*|permission|permit\p{L}*|authori[sz]\p{L}*|confirm\p{L}*|review\p{L}*|clearance|blessing|green light|go[- ]?ahead|sign(?:ed|s|ing)?[- ]?off|(?:my|your|an?|the|final|explicit|written|verbal) ok(?:ay)?)\b/iu;
/** They take it back, or do it themselves. */
const TAKEN_BACK =
  /\b(?:never ?mind|second thoughts?|not (?:now|today)|leave (?:it|this|that)|leave .* (?:to|for) me|myself|no longer)\b|^(?:should|shall) (?:i|we)\b/iu;
/** They want to look at it, or nothing more than a draft. */
const LOOKS = new RegExp(
  '\\blet me\\b(?! know)|\\bshow (?:me|(?:it|this|that|them|the \\p{L}+) to me)\\b|\\b(?:ask|check (?:\\p{L}+ )?with|past|by) me\\b|\\bneed\\p{L}* .*\\b(?:me|my)\\b' +
    "|\\bi(?:'d| would|'ll| will)?(?: (?:want|need|like|have))?(?: to)? (?:\\p{L}+ )?(?:see|look|check|read|glance|go over)\\b" +
    '|\\b(?:only|just|as|an?) (?:an? |the |short |quick |rough )*draft\\b|\\bdraft only\\b',
  'iu',
);
/** The same in German, where the request itself is not understood. */
const GERMAN =
  /(?<!\p{L})(?:wenn|falls|sobald|bevor|nachdem|erst|nur|ohne|nicht|vorher|zuerst|später|selbst|warte|zeig\p{L}*|freigabe|freigeb\p{L}*|freigegeben|genehmig\p{L}*|zustimm\p{L}*|erlaub\p{L}*)(?!\p{L})/iu;
/** "Send it if you may" leaves the decision with the permission itself. */
const IF_YOU_MAY = /,? if you (?:may|can|are allowed(?: to)?)$/iu;
const READER = "(?:(?i:her|him|them)|\\p{Lu}[\\p{L}'-]*(?: \\p{Lu}[\\p{L}'-]*)?)";
/** "Ask Mira if she can come": the question is hers, and the words behind it still count. */
const HER_QUESTION = new RegExp(`\\b((?i:ask) ${READER}) (?i:if|whether)\\b`, 'u');
/** "Ask Mira to confirm the time": what she is to do, as long as neither the owner nor the bot comes into it. */
const HER_PART = new RegExp(
  `\\b(?i:ask|tell|remind) ${READER} (?i:to|for) (?!.*(?:[,;–—]|\\s-|\\b(?i:i|me|my|mine|we|us|our|you|your|and|or|but|then)\\b)).*$`,
  'u',
);
/** "Draft a mail to Mira" asks for no more than that, unless "send it" follows. */
const DRAFTS = new RegExp(`${ASKING}(?:draft|prepare|compose|sketch|outline)\\b`, 'iu');
/** "Email Mira the plan tomorrow" is about when it goes. "Tell Mira we meet tomorrow" and "tomorrow's plan" are not. */
const TIME =
  '(?:tomorrow|tonight|next \\p{L}+|on \\p{L}+day|(?:this|in the) (?:morning|afternoon|evening)|in an? \\p{L}+|(?:in|at) \\d+(?::\\d+)?(?: ?[ap]m| \\p{L}+)?)';
const DELAYED = new RegExp(
  `\\b(?i:${VERB})(?: (?i:to))? ${READER} (?i:${TIME})(?![\\p{L}'])|^(?!.*(?::|\\b(?i:tell|that|about|i|i'm|i'll|we|you|he|she|it|they|is|are|was|will|can)\\b)).* (?i:${TIME})(?: (?i:morning|afternoon|evening|at \\d+))?$`,
  'u',
);
/** A word about the message itself, which is no request for it. */
const OF_MAIL = new RegExp(`\\b(?:${VERB}(?:ing|ting|s)?|drafts?|sent|go(?:es)? out|leaves?)\\b`, 'iu');
const OWN_VIEW = /\b(?:i|me|my)\b.*\b(?:it|this|that|them)\b|\b(?:it|this|that|they)\b.*\b(?:me|my)\b/iu;
const LEAD = new RegExp(`^(?:${FILLER}[\\s,]+)+`, 'iu');

/** Only these words are about what is held already. "Email Mira" after "only with my approval" is what the condition is for. */
const SENDS_IT =
  /\bsend (?:it|this|that|them|(?:the|that|this) (?:draft|e?-?mail|message|reply|answer|text))\b/iu;

/** Whether anything in a sentence could keep the message back. `asked`: a message is asked for in it or before it. */
function isDoubtful(sentence: string, asked: boolean, isRequest: boolean): boolean {
  const words = sentence.replace(LEAD, '').replace(IF_YOU_MAY, '').replace(HER_QUESTION, '$1');
  if ([LOOKS, TAKEN_BACK, GERMAN].some((form) => form.test(words))) return true;
  if (words.split(/,|\s-+\s|[–—]/u).some((part) => NO.test(part.trim()))) return true;
  if (DRAFTS.test(sentence) && !SENDS_IT.test(sentence)) return true;
  if (isRequest && DELAYED.test(words)) return true;
  if (CONDITION.test(words) && (asked || OF_MAIL.test(words))) return true;
  if (DECISION.test(words.replace(HER_PART, ''))) return true;
  return asked && !isRequest && !REFUSAL.test(words) && (OF_MAIL.test(words) || OWN_VIEW.test(words));
}

const literal = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const spaced = (s: string): string => s.replaceAll(/[^\S\n]+/g, ' ');
const straight = (s: string): string => s.replaceAll(/[\u2018\u2019]/g, "'");
const SENTENCE_END = /[.!?;]+["'”’»]*(?=\s|$)|\n+/;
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
/*
 * What the owner dictates is no instruction. It is taken out only where it surely is dictated: in quotes, behind the colon
 * of an address or of a named field, and never past the first mark that can close them. What is left in counts as said.
 * A subject of one word needs no quotes, as one word holds no condition.
 */
const QUOTED =
  /: *(?:“[^"“”«»\n]*”|«[^"“”«»\n]*»|"[^"“”«»\n]*(?<!\s)"(?![\p{L}\p{N}])|[‘'](?:[^'‘’\n]|(?<=\p{L})['’](?=\p{L}))*(?<!\s)['’](?![\p{L}\p{N}]))/gu;
const FIELD = '(?:subject|body|text|message)';
const DICTATES = new RegExp(
  `${ASKING}${VERB}(?: to)?(?: (?:[^\\s,:]+@[^\\s,:]+|(?!(?:with|and|the|${FIELD}|saying)\\b)[\\p{L}'-]+(?: (?-i:\\p{Lu})[\\p{L}'-]*)?))?` +
    `(?:,?(?: and)?(?: with)?(?: the)? (?:${FIELD}|saying)(?:: (?:""|[\\p{L}\\p{N}'-]+))?|: "")*$`,
  'iu',
);
function outsideFields(said: string): string {
  let start = 0;
  let outside = '';
  for (const quoted of said.matchAll(QUOTED)) {
    outside += said.slice(start, quoted.index);
    const line = outside.split(SENTENCE_END).at(-1)?.trim() ?? '';
    outside += DICTATES.test(line) ? ': ""' : quoted[0];
    start = quoted.index + quoted[0].length;
  }
  return outside + said.slice(start);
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
 * What these words of the owner come to for a message to `readers`. What they say later counts before what they said first,
 * and only "send it" ends a hold. Before a handoff has readers, no named refusal can be ruled out.
 * `isHere`: the talk is about it, so that "send it" means this one.
 */
export function wishOf(said: string, readers: readonly Called[], isHere: boolean): Wish {
  const held: Wish = { isHeld: true, isAll: false, who: new Set() };
  let wish: Wish = { isHeld: false, isAll: false, who: new Set() };
  let asked = false;
  for (const sentence of sentencesOf(outsideFields(straight(spaced(said))))) {
    const clauses = clausesOf(sentence);
    const isRequest = clauses.some((c) => REQUEST.test(c));
    asked ||= isRequest;
    if (isDoubtful(sentence, asked, isRequest)) {
      wish = held;
      continue;
    }
    for (const clause of clauses) {
      const told = readers.filter((p) => isTold(clause, p)).map((p) => p.handle);
      if (REQUEST.test(clause)) {
        const isAll = isHere && NO_MORE.test(clause);
        if ((isAll || told.length > 0) && (!wish.isHeld || SENDS_IT.test(clause)))
          wish = { isHeld: false, isAll: wish.isAll || isAll, who: new Set([...wish.who, ...told]) };
      } else if (
        NO.test(clause) ||
        (TOLD_NOT.test(clause) && told.length > 0) ||
        (REFUSAL.test(clause) && (readers.length === 0 || told.length > 0 || !namesSomebody(clause)))
      )
        wish = held;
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
