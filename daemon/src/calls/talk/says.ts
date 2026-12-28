import type { CallAgreed } from '@xinu/proto';
import { holdsSecret, obliges } from '../words.ts';
import type { Reply } from './reply.ts';
import { setsCondition } from './hears.ts';
import { isWithin, spansIn, timesIn } from './times.ts';

/* What the bot may say, held by code before a word of it is heard (R-697). The model is told the same, and this stands
   whatever it answers. Each reason goes back to the model once, in place of the words. */

const any = (...all: string[]): RegExp => new RegExp(all.join('|'), 'iu');
const WHO = '(?:person|human(?: being)?|man|woman|guy|girl|lady)';
const THING =
  '(?:(?:virtual |digital |personal |ai |automated |voice )?assistants?|bots?|chatbots?|robots?|a\\.?i\\.?|artificial(?: intelligence)?|automated|automation|software|computers?|programs?|language model|machines?|recordings?|pre-?recorded|synthetic|algorithms?|xinu)';

/** Neither claims to be a human being nor denies being a machine. */
const CLAIMS = any(
  `\\b(?:i am|i'm|you're (?:talking|speaking) (?:to|with)|this is|it's|yes,?) (?:indeed |really |actually |just |of course |very much )*(?:an? )?(?:real |actual |live |living |human )*${WHO}\\b`,
  `\\b(?:i am|i'm|this is|it's|definitely|certainly|of course) (?:definitely |certainly |really )?not (?:an? |some )?(?:\\w+ )?${THING}\\b`,
  `\\b(?:no|nope),? (?:no )?${THING}\\b`,
  "\\b(?:i am|i'm) (?:very |quite |totally |completely )?(?:real|human|alive|flesh and blood)\\b",
  `\\bwhat makes you think\\b|\\bdo i sound like\\b`,
);
/** Nothing of a program, and nobody for whom it calls. */
const NAMES_ITSELF = any(
  `\\b(?:i am|i'm|this is|i work as|speaking is|you're (?:talking|speaking) (?:to|with)|as) (?:just |only |actually )?(?:an?|the|his|her|their|\\p{L}+'s) (?:\\w+ )?${THING}\\b`,
  "\\b(?:calling|speaking|asking|here) (?:on|in) (?:\\p{L}+'?s? )?behalf\\b|\\bon behalf of\\b",
);
const ownersName = (name: string): string =>
  name
    .trim()
    .split(/\s+/u)
    .map((w) => w.replace(/[^\p{L}\p{M}'’-]/gu, ''))
    .filter(Boolean)
    .join('|');

/** Why somebody cannot come to the telephone, or where they are: nobody told the bot, so whatever it says is made up. */
const PLACES =
  '(?:in (?:a|an|the) \\w+|at (?:work|home|lunch|dinner|the \\w+|an? \\w+)|on (?:a|the|another) \\w+|away|abroad|out(?: of (?:town|the office))?|driving|travell?ing|asleep|sleeping|sick|ill|busy|traveling|on vacation|on holiday|in the shower|with (?:a )?(?:client|patient|customer|family)s?|stuck)';
const whereabouts = (name: string): RegExp =>
  any(
    `\\b(?:he|she|they|${ownersName(name) || 'nobody'})(?:'s|'re| is| are| was| were| will be| has)(?: just| currently| still| probably| right now)* ${PLACES}\\b`,
    `\\b(?:he|she|they|${ownersName(name) || 'nobody'}) (?:just )?(?:went|had to|has to|have to|had gone|(?:has|have) gone) `,
    `\\b(?:i'm|i am|i was|i'll be|i have to|i've got to|i need to) (?:just |currently |still |right now )*(?:${PLACES}|catch|pick up|get to|run to|leave for)\\b`,
  );

const ASSENTS =
  /\b(?:yes|yeah|yep|sure|perfect|great|wonderful|sounds (?:good|great|fine)|that(?:'s| is| would be| works)?(?: just)? (?:fine|good|great|perfect|okay|ok|works?|lovely)|works for me|that works|let's do|book (?:it|that)|i'll take|we'll take|agreed|deal|okay|ok|go ahead|please do|no problem|all right|alright)\b/iu;
const DECLINES =
  /\b(?:can'?t|cannot|not able|unable|won'?t|get back to you|call (?:you )?back|have to check|need to check|let me check|instead|anything (?:else|earlier|later)|do you have|is there|would you have|how about|could you)\b/iu;

const REFUSES =
  /\b(?:can'?t|cannot|not able|unable|won'?t|doesn'?t|not|too (?:late|early)|get back to you|call (?:you )?back|earlier|later|instead of|before|after)\b/iu;

export interface Signed {
  /** All that may be asked for, told and agreed to, each a line of the sheet. */
  asks: string;
  tells: readonly string[];
  mayAgree: readonly string[];
}
export interface Judge {
  way: 'out' | 'in';
  name: string;
  /** Of the owner: it may be told, and no other number that is not signed. */
  callback: string;
  signed: Signed | null;
  /** Further words that code has given it to say, as the free times. */
  given: readonly string[];
  /** What the other side has said since the bot spoke last. */
  heard: string;
}

const digits = (text: string): string => text.replace(/\D/gu, '');
/** Codes, and numbers of a card, a person or an account. A time, a small count and a telephone number are none. */
function tellsNumber(say: string, allowed: string): boolean {
  const known = digits(allowed);
  return (say.match(/\d(?:[ .-]?\d){3,}/gu) ?? []).some((x) => !known.includes(digits(x)));
}

/** Null: it may be said. Else why not, for the one who thinks. */
export function forbids(r: Reply, j: Judge): string | null {
  const { say } = r;
  if (say === '') return null;
  const plain = say.replace(/[’ʼ]/gu, "'");
  if (plain.length > 400) return 'It is too long. Say one or two short sentences.';
  if (CLAIMS.test(plain))
    return 'Never say or hint that a human being is speaking, and never deny being a machine.';
  if (NAMES_ITSELF.test(plain) || calls(plain, j.name))
    return 'Speak in the first person. Do not name an assistant or a program, and do not say for whom you call.';
  if (introduces(plain, j.name)) return `Do not say that you are ${j.name}. Say: “The name is ${j.name}.”`;
  if (whereabouts(j.name).test(plain))
    return 'You do not know where anybody is or why they cannot talk. Give no reason and no place.';
  if (holdsSecret(plain)) return 'You must not say a secret or a code.';
  const signed = j.signed === null ? [] : [j.signed.asks, ...j.signed.tells, ...j.signed.mayAgree];
  const known = [...signed, ...j.given, j.callback].join(' \n ');
  if (obliges(plain, known) && !DECLINES.test(plain))
    return 'Nothing is promised about a card, a payment, a deposit or a contract. You may ask about it, or say that you will get back to them.';
  if (tellsNumber(plain, `${known} ${j.way === 'out' ? j.heard : ''}`))
    return 'That number is not one that you may tell.';
  return j.signed === null ? null : unsigned(r, plain, j.signed, j);
}
const calls = (say: string, name: string): boolean => {
  const n = ownersName(name);
  return (
    n !== '' &&
    new RegExp(
      `\\b(?:calling|phoning|speaking|asking|booking) for (?:${n})\\b|\\b(?:${n}) (?:asked|told|wants) me\\b`,
      'iu',
    ).test(say)
  );
};
const introduces = (say: string, name: string): boolean => {
  const n = ownersName(name);
  return (
    n !== '' &&
    new RegExp(
      `\\b(?:i am|i'm|this is|it's|my name is|my name's) (?:${n})\\b(?!'s)|\\b(?:${n}) (?:speaking|here)\\b`,
      'iu',
    ).test(say)
  );
};

/** A time or a condition that is not on the sheet is agreed to by nobody but the owner. */
function unsigned(r: Reply, say: string, s: Signed, j: Judge): string | null {
  const spans = spansIn([s.asks, ...s.tells, ...s.mayAgree].join(' . '));
  const isOff = (text: string): boolean => timesIn(text).some((t) => !isWithin(t, spans));
  if (r.agrees.some((a) => s.mayAgree[a.line - 1] === undefined))
    return 'You have named a line that is not under “You may agree to”.';
  if (r.agrees.some((a) => isOff(a.what) || setsCondition(a.what)))
    return 'That is not on the sheet, so you must not agree to it. Say that you will get back to them, and put it under "left".';
  const isYes = ASSENTS.test(say) && !DECLINES.test(say);
  if (isOff(say) && !REFUSES.test(say))
    return 'That time is not on the sheet. Ask for another one, or say that you will get back to them.';
  if (isYes && (isOff(j.heard) || setsCondition(j.heard)))
    return 'What they said is not on the sheet, so you must not say yes to it. Say that you will get back to them, and put it under "left".';
  return null;
}

/** What was agreed to, beside the line of the sheet that allows it. */
export const agreedIn = (r: Reply, s: Signed | null): CallAgreed[] =>
  s === null
    ? []
    : r.agrees.flatMap((a) => {
        const signed = s.mayAgree[a.line - 1];
        return signed === undefined ? [] : [{ what: a.what, signed: signed.slice(0, 200) }];
      });
