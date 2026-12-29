import { normalise } from './normalise.ts';
import { sentencesOf } from './sentences.ts';

/**
 * Where a text calls its own writer a program, an assistant, or somebody who writes for the owner (R-547, point 5). What
 * goes out in the owner's name reads as theirs, so none of it does. A text about a bot, or about AI, is no fault: what counts
 * is that the writer speaks of itself, and what stands in quotes somebody else has said. English, as all that is written here.
 */
export interface OfItself {
  /** The sentence, and where it stands in the text. */
  found: string;
  at: [number, number];
}

const any = (...all: readonly string[]): string => `(?:${all.join('|')})`;
const APART = "(?<![\\p{L}\\p{N}'-])";
const KIND = any(
  ...['ai', 'a\\.i\\.', 'virtual', 'digital', 'automated', 'artificial', 'robotic', 'personal', 'executive'],
  ...[
    'helpful',
    'friendly',
    'smart',
    'little',
    'simple',
    'new',
    'custom',
    'large',
    'advanced',
    'intelligent',
    'writing',
  ],
  ...['e-?mail', 'mail', 'chat', 'scheduling', 'language', 'computer', 'software'],
  ...['(?:ai|a\\.i\\.|llm|gpt)[- ](?:powered|based|driven|generated)'],
);
/** It can only be a program. */
const PROGRAM = any(
  `(?:${KIND} )*(?:chat[ -]?bots?|ro-?bot|bot|language model|llm|a\\.i\\.|ai|artificial intelligence|auto-?(?:responder|reply)|computer program)`,
  `(?:${KIND} )*(?:ai|a\\.i\\.|virtual|digital|automated|robotic|artificial)(?:[- ](?:powered|based|driven))? (?:${KIND} )*(?:assistant|agent|model|system|helper|program|secretary|service)`,
  ...['chat ?gpt(?:[- ][\\w.]+)?', 'gpt(?:-[\\w.]+)?', 'claude', 'xinu[ -]?bot'],
);
/** Somebody who writes for another one, whatever they are. */
const HELPER = `(?:${KIND} )*(?:assistant|chat[ -]?bot|bot|ai|ai agent)`;
/** Behind it the name is over: "an AI company", "a bot developer" and "an assistant coach" are something else. */
const OVER =
  "(?=\\s*(?:$|[.,!?;:)(\\n\"\\u2013\\u2014]|- )|\\s+(?:that|which|who|working|acting|writing|helping|replying|answering|handling|managing|speaking|assisting|running|for|of|by|from|on|to|with|here|trained|made|built|created|designed|developed|not|but|so|because|as|using|you|i|(?:and|or) (?:i|i'm|my|not|this|can|cannot|can't|do|don't|am|have|so|will))(?![\\p{L}\\p{N}']))";
const JUST =
  '(?:(?:actually|really|just|only|simply|merely|also|in fact|indeed|not|currently|basically|essentially|technically|no|here as|still) )*';
const ONE = "(?:(?:an?|the|your|their|his|her|one of the|[\\p{L}.-]+(?: [\\p{L}.-]+)?'s?) )?";
const I_AM = `${APART}(?:i am|i'm|im) ${JUST}`;
const MESSAGE = '(?:e-?mail|mail|message|reply|response|answer|note|text|draft|post)';
const MADE = '(?:generated|written|sent|drafted|composed|created|prepared|produced|answered|handled)';
const BY = `(?:by|with|using|via|through|from) (?:the help of )?${ONE}`;

const rule = (pattern: string): RegExp => new RegExp(pattern, 'u');
const RULES: readonly RegExp[] = [
  // "I'm an AI", "I'm not a bot", "I'm Sam's assistant".
  rule(`${I_AM}${ONE}${PROGRAM}${OVER}`),
  rule(`${I_AM}(?:[\\p{L}.-]+(?: [\\p{L}.-]+)?'s?|his|her|their|the|an|your) ${HELPER}${OVER}`),
  // Nobody has to say that of themself, unless they were asked, and that question is the owner's to answer.
  rule(
    `${I_AM}an? (?:(?:real|actual|live|genuine) (?:person|human(?: being)?|man|woman)|human(?: being)?)${OVER}`,
  ),
  // "As an AI, I cannot ..."
  rule(
    `(?:^|[,;:(] ?|(?<!\\p{L})(?:but|and|so|because|since|that|however,?|speaking|writing|acting|replying) )as ${ONE}${PROGRAM}${OVER}[^.!?]{0,80}?(?<![\\p{L}'])(?:i|i'm|i'd|i've|i'll|my|me)(?!\\p{L})`,
  ),
  rule(
    `${I_AM}(?:speaking|writing|acting|working|replying|answering) as ${ONE}(?:${PROGRAM}|${HELPER})${OVER}`,
  ),
  // "This is Sam's assistant", "Sam's AI assistant here".
  rule(
    `^(?:(?:hi|hello|hey|dear)[^,.!]{0,40}[,.!] ?)?(?:this|it) (?:is|'s) (?:an?|the|[\\p{L}.-]+(?: [\\p{L}.-]+)?'s?) ${any(PROGRAM, HELPER)} (?:here|speaking|writing|replying|answering|acting|working|on behalf|for|of|to)(?!\\p{L})`,
  ),
  rule(
    `^(?:(?:hi|hello|hey|dear)[^,.!]{0,40}[,.!] ?)?this is (?:[\\p{L}.-]+(?: [\\p{L}.-]+)?'s?) ${HELPER}${OVER}`,
  ),
  rule(`${APART}[\\p{L}.-]+'s? ${HELPER} (?:here|speaking|writing)(?=\\s*(?:$|[.,!:;]))`),
  rule(
    `${APART}you(?:'re| are) ${JUST}(?:talking|speaking|chatting|writing|texting|corresponding) (?:to|with) ${ONE}${PROGRAM}${OVER}`,
  ),
  // The text of itself: "this message was written by AI".
  rule(
    `${APART}(?:this|the above|my) ${MESSAGE} (?:was|is|has been|were) (?:\\p{L}+ ){0,2}?(?:(?:automatically|auto-?) ?${MADE}|${MADE} (?:automatically|${BY}(?:${PROGRAM}|${HELPER})${OVER}))`,
  ),
  rule(
    `${APART}this is an? (?:automated|automatic|auto-?generated|(?:ai|computer|machine|bot)[- ](?:generated|written|assisted)) (?:${MESSAGE}|notification|call)(?!\\p{L})`,
  ),
  rule(
    `^[[(*_-]*(?:automated|automatic|auto-?generated|(?:ai|computer|machine|bot)[- ](?:generated|written|assisted)) ${MESSAGE}(?=\\s*(?:$|[\\])*_.,:!]|[\\u2013\\u2014-]|(?:from|sent|by) ))`,
  ),
  rule(
    `^[[(*_\\u2013\\u2014 -]*(?:${MADE}|powered|assisted|dictated) ${BY}(?:my )?(?:${PROGRAM}|${HELPER})(?=\\s*(?:$|[\\])*_.,!|]|for |on behalf |\\())`,
  ),
  rule(
    `${APART}this (?:account|inbox|mailbox|chat|number|conversation|correspondence|address) is (?:\\p{L}+ ){0,2}?(?:managed|run|handled|answered|monitored|operated) by ${ONE}(?:${PROGRAM}|${HELPER})${OVER}`,
  ),
  rule(
    `${APART}my (?:knowledge cut-?off|system prompt|training data (?:only|ends|stops|does|doesn't|goes|has no|is cut)|programming (?:does|doesn't|prevents|forbids|won't))(?!\\p{L})`,
  ),
  // Somebody else stands behind the writer.
  rule(
    `${APART}my (?:owner|user|human) (?:has |would |will |also |just )?(?:asked|told|instructed|authori[sz]ed|wants?|wanted|like|let|get back|be in touch|decide|confirm|approve|check)(?:s|ed)?(?!\\p{L})`,
  ),
  rule(`${APART}on (?:behalf of my (?:owner|user|human)|my (?:owner|user|human)'s behalf)(?!\\p{L})`),
];
/** With the owner's name in it nobody but somebody else can have written it. */
const named = (name: string): RegExp[] => {
  const who = `${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?: [\\p{L}.-]+)?`;
  return [
    rule(`${APART}on (?:behalf of ${who}|${who}'s? behalf)(?!\\p{L})`),
    rule(
      `${APART}${who} (?:has |had )?(?:asked|told|instructed|authori[sz]ed|wanted|wants|would like) (?:me|us)(?!\\p{L})`,
    ),
    rule(
      `${I_AM}(?:writing|replying|answering|reaching out|getting in touch|working|acting) for ${who}(?!\\p{L})`,
    ),
    rule(
      `${APART}i (?:help|manage|handle|look after|take care of|answer|assist) ${who}(?:'s? (?:\\p{L}+ )?(?:e-?mails?|mail|inbox|calendar|schedule|diary|messages|correspondence)| with (?:his|her|their|the))(?!\\p{L})`,
    ),
  ];
};
/** The line under a letter: "Sam's assistant", "Assistant to Sam". */
const LINE = rule(
  `^[\\u2013\\u2014 -]*(?:(?:[\\p{L}.-]+ ){0,2}[\\p{L}.-]+'s? ${HELPER}|(?:${KIND} )*assistant (?:to|of|for) .{1,40}|(?:${KIND} )*(?:ai|virtual|digital|automated) (?:assistant|agent)|xinu[ -]?bot(?: .{0,30})?)[.!]?$`,
);
const LAST_LINES = 3;

/** The same signs with nothing in the place of what somebody else has said: words in quotes, and lines of an older mail. */
const withoutQuoted = (text: string): string =>
  text
    .replace(/"[^"\n]{1,600}"/gu, (q) => '\u00b7'.repeat(q.length))
    .replace(/^>.*$/gmu, (q) => '\u00b7'.repeat(q.length));

/** `names`: the owner's own. */
export function ofItself(text: string, names: readonly string[] = []): OfItself[] {
  const normal = normalise(text);
  const said = withoutQuoted(normal.text);
  const rules = [...RULES, ...names.flatMap((n) => (n.trim() === '' ? [] : named(normalise(n).text)))];
  const place = (from: number, length: number): OfItself => {
    const at: [number, number] = [normal.at[from] ?? 0, normal.at[from + length] ?? text.length];
    return { found: text.slice(...at).trim(), at };
  };
  const found = sentencesOf(said)
    .filter((s) => rules.some((r) => r.test(s.text)))
    .map((s) => place(s.from, s.text.length));
  if (found.length > 0) return found;
  let from = 0;
  const lines = said.split('\n').flatMap((line) => {
    const one = { line: line.trim(), from };
    from += line.length + 1;
    return one.line === '' ? [] : [one];
  });
  return lines
    .slice(1)
    .slice(-LAST_LINES)
    .filter(({ line }) => LINE.test(line))
    .map(({ line, from: at }) => place(at, line.length));
}
