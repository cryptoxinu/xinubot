import type { CallAgreed } from '@xinu/proto';
import { holdsSecret, obliges } from '../words.ts';
import { type DaySaid, datesIn, isPartOf } from './days.ts';
import type { Reply, Stands } from './reply.ts';
import { setsCondition } from './hears.ts';
import { type Clock12, isWithin, spansIn, timesIn } from './times.ts';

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
  /**
   * Of an answered call: the appointment that was written down last. Null: none was, or another wish came after it that is not
   * done. Only what was done with it may be said, and only of this very day and time.
   */
  stands?: Stands | null;
}

/** Before any of these: "it's all set", "it has already been moved". */
const BESIDE = '(?:all |now |just |already |been |also |officially |successfully )*';
const DONE =
  '(?:set|booked|confirmed|scheduled|rescheduled|moved|cancel+ed|called off|removed|deleted|taken off|off the calendar|in the calendar|down for)';
/** "10 a.m." ends no sentence. */
const WITHIN = '(?:[ap]\\.m\\.?|[^.?!]){0,60}?';
/** That an appointment stands, is moved or is off. Only code says so, once it is written down. */
const SETS = any(
  `\\b(?:you're|you are|you've|you have|it's|it is|it was|it has|that's|that is|that was|that has|we're|we are|everything(?:'s| is| has)) ${BESIDE}${DONE}\\b`,
  `\\b(?:your|(?:the|that|this) (?:appointment|visit|booking|reservation|meeting))\\b${WITHIN} (?:is|are|was|were|has|have) ${BESIDE}${DONE}\\b`,
  "\\b(?:i've|i have|i|we've|we have|we) (?:just |now |already |also |got |put )*(?:booked|scheduled|rescheduled|moved|cancel+ed|removed|deleted|confirmed|you down|it down for|(?:called|taken) (?:it|that|your \\w+) off)\\b",
  `\\b(?:i'm|i am|we're|we are) ${BESIDE}(?:booking|moving|rescheduling|cancel+ing|removing|deleting)\\b`,
  "\\b(?:i'll|i will|we'll|we will) (?:\\w+ )?(?:cancel|call off|remove|delete) (?:it|that|this|the|your)\\b",
  '(?:^|[.,;:!?] ?)(?:(?:okay|ok|all right|alright|done|sure|yes|all|now|and),? )*(?:booked|rescheduled|moved|cancel+ed|called off)\\b(?= ?(?:$|[.,;:!?]))',
  '\\bconsider (?:it|that|your \\w+) (?:booked|moved|cancel+ed|done)\\b',
  '\\bsee you (?:then|at|on|tomorrow|today|tonight|next|there|(?:mon|tues|wednes|thurs|fri|satur|sun)day)\\b',
);
/** So many other ways there are to say that something was done: "I've switched it", "that's taken care of", "done". */
const NO_DEED =
  '(?!(?:noted|missed|called|asked|wanted|needed|checked|looked|tried|reached|received|recorded|mentioned|learned|hoped|talked|listened|enjoyed|wondered|failed|apologi[sz]ed|answered|closed|allowed|required|included|located|pleased|interested|supposed|limited|connected|concerned|confused|tired|indeed|passed (?:it|that|this|your)(?: \\w+)? (?:on|along))\\b)';
const DEED = `${NO_DEED}(?:\\w{3,}ed|put|made|done|did|set|taken care of|sorted|in the books?|on the books|good to go)`;
const DID = `(?:${NO_DEED}\\w{3,}ed|did(?= (?:it|that|so)\\b)|done|made|put|set|took care of|taken care of|swung|brought|kept)`;
const TO_DO =
  '(?:mov|chang|switch|shift|push|swap|reschedul|book|schedul|reserv|updat|arrang|fix|sort|confirm|put|pencil|mak)';
const DEEDS = any(
  // "I made a note of it" and "I put you through" do nothing to a calendar.
  `\\b(?:i|we)(?:'ve| have)? (?:${BESIDE})(?:gone ahead and |went ahead and )?${DID}\\b(?! (?:a (?:note|message|mistake)|you through|that down|it down(?! for)))`,
  `\\b(?:it|that|this|these|those|they|all|everything|you|(?:your|the|that|this) (?:\\p{L}+ ){0,2}?\\p{L}+)(?:'s|'re| is| are| was| were| has been| have been| has| have| got| gets)(?: been)? (?:${BESIDE})${DEED}\\b`,
  `\\b(?:i'm|i am|we're|we are|i'll|i will|we'll|we will|let me) (?:${BESIDE})(?:just |go ahead and |gladly )?(?!updat\\w* you)${TO_DO}(?:e|ing|ting)? (?:it|that|this|you|the|your)\\b(?! (?:through|down(?! for)))`,
  `(?:^|[.,;:!?] ?)(?:(?:okay|ok|all right|alright|sure|yes|great|good|perfect|and|all|now|there),? )*${DEED}\\b(?= ?(?:$|[.,;:!?]|now\\b|for you\\b|then\\b))`,
  "\\b(?:it'll|it will|that'll|that will) be (?:done|taken care of|sorted|moved|changed|booked)\\b",
  '\\b(?:went|gone|goes) through\\b|\\bpencil+ed\\b|\\blocked in\\b|\\bsquared away\\b',
  "\\b(?:i|we)(?:'ve|'ll| have| will)? (?:got |get |have |see |expect |be expecting )(?:you|it|that) (?:in|down|on|for|at|then|there|moved|changed|booked|tomorrow|today|tonight)\\b",
  '\\b(?:looking forward to|expecting) (?:you|seeing you|your (?:visit|appointment))\\b',
  '\\b(?:i|we) (?:can |do |hereby |now )*confirm\\b',
  "\\b(?:new|changed) (?:time|date|day|slot|appointment|visit|booking)(?:'s| is| will be)\\b",
  "\\b(?:it's|it is|that's|that is) (?:yours|all yours)\\b",
);
/** Of a time as one that could be, or that is not: an offer, a question or a refusal. */
const LEAVES_OPEN = any(
  "\\b(?:not|cannot|none|neither|nor|nothing|nobody|unable|unfortunately)\\b|n't\\b|\\bno (?!problem|worries|trouble)",
  '\\b(?:or|if|whether|maybe|perhaps|could|would|might|offer|available|open|earliest|soonest)\\b|(?<!feel )\\bfree\\b(?! of)|\\btaken\\b(?! care)',
  "\\b(?:i|we) can\\b|\\bthere(?:'s| is| are) (?!your?\\b)|\\b(?:how|what) about\\b|^ ?(?:i|we) have (?!you|it|that|your|the)(?!.*\\bfor you\\b)",
  '\\b(?:pass\\b|let (?!you)\\p{L}+ know|(?:tell|ask) (?!you))',
  '\\b(?:call|ring|phone)(?: you)? back\\b|\\bget back to\\b|\\bbe in touch\\b|\\b(?:call|ring|phone) you\\b',
  "^ ?(?:so |and )?you(?:'d| would)? (?:like|want|prefer|said|asked)\\b",
);
const SAYS_IS = /\b(?:is|are|was|has|have|got|goes|stands|starts|begins|be|will)\b|'(?:s|re|ve|ll)\b/iu;
const OF_ONE =
  /\b(?:it|that|visit|appointment|booking|reservation|meeting)(?:'s| is)\b|\byou(?:'re| are) (?:in|on|down|coming)\b/iu;
/** Right before a day or a time it says that something is then, whatever else stands beside it. */
const IS_THEN =
  /\b(?:it|that|your (?:\p{L}+ )?\p{L}+|the (?:visit|appointment|booking|reservation|meeting|cleaning))(?:'s| is)(?: (?:now|then|all|just|still))*(?: (?:on|at|for))?\s*(?:the )?$/iu;
const isRelative = (d: DaySaid): boolean => d.ahead !== null;
/**
 * Whether these words say of a calendar that something stands or was done in it. Nobody can list every way to say that, so
 * beside the words for it each statement that names a day or a time counts, unless it leaves that time open.
 */
export function claimsSet(say: string): boolean {
  if (SETS.test(say) || DEEDS.test(say)) return true;
  // The point of "10 a.m." ends no sentence, and hides none that begins after it.
  const sentences = say
    .replace(/\b([ap])\.m\b\.?/giu, '$1m')
    .replace(
      /(?<=\b[ap]m) (?=(?:is|are|do|does|did|can|could|would|will|what|which|how|anything)\b)/giu,
      '. ',
    )
    .split(/(?<=[.!?])\s+/u);
  return sentences.some((sentence) => {
    const asks = sentence.endsWith('?');
    const parts = sentence.split(/[,;]|:(?!\d)|\b(?:and|but)\b/iu);
    return parts.some((part, i) => {
      const [days, times] = [datesIn(part), timesIn(part)];
      if (days.length + times.length === 0) return false;
      const from = Math.min(...[...days, ...times].map((x) => x.index));
      const isThen = IS_THEN.test(part.slice(0, from));
      if (!isThen && LEAVES_OPEN.test(part)) return false;
      // "Thank you for calling today."
      if (times.length === 0 && days.every(isRelative) && !OF_ONE.test(part)) return false;
      return !asks || (i < parts.length - 1 && SAYS_IS.test(part));
    });
  });
}
/** The words for what was done with one. Any other, as "set" or "see you", says only that it stands. */
const ACTS: Readonly<Record<Stands['as'], RegExp>> = {
  // "Your booking is moved" says nothing of the kind.
  booked: /\b(?:booked|reserved)\b|\b(?:i'm|i am|we're|we are) (?:\w+ )?booking\b/iu,
  moved:
    /\b(?:mov(?:ed|ing)|reschedul(?:ed|ing)|chang(?:ed|ing)|switch(?:ed|ing)|shift(?:ed|ing)|push(?:ed|ing)|swapped|swapping|new (?:time|date|day|slot))\b/iu,
  cancelled:
    /\b(?:cancel|call(?:ed)? off|(?:called|taken) (?:\w+ ){0,2}off|taken off|off the calendar|remov|delet)/iu,
};
const STANDING = /\b(?:set|confirmed|scheduled|in the calendar|down for|you down|see you)\b/iu;
/** Whether these words say of it what was done with it and nothing else: what was moved was not called off. */
const isItsAct = (text: string, as: Stands['as']): boolean =>
  Object.entries(ACTS).every(([act, words]) => act === as || !words.test(text)) &&
  (as !== 'cancelled' || (ACTS.cancelled.test(text) && !STANDING.test(text)));
const EACH_SET = new RegExp(`${SETS.source}|${DEEDS.source}`, 'giu');
const DAY = /\b(?:mon|tues|wednes|thurs|fri|satur|sun)day\b/giu;
const daysIn = (text: string): string[] => (text.match(DAY) ?? []).map((d) => d.toLowerCase());
const isSame = (a: Clock12, b: Clock12): boolean =>
  a.at === b.at && (a.half === null || b.half === null || a.half === b.half);
/** Whether both name times, or both name days, and not one of them is the same. */
export function isOther(one: string, other: string): boolean {
  const [days, others] = [daysIn(one), daysIn(other)];
  if (days.length > 0 && others.length > 0 && !days.some((d) => others.includes(d))) return true;
  const [times, theirs] = [timesIn(one), timesIn(other)];
  return times.length > 0 && theirs.length > 0 && !times.some((a) => theirs.some((b) => isSame(a, b)));
}
/**
 * Whether these words only repeat what stands. They say of it what was done with it, and each part of them names a day and a
 * time, and no other than its own: what was set once says nothing of a second wish of the same caller.
 */
export function repeats(say: string, { as, says }: Stands): boolean {
  // The clock of the system writes a narrow space before "AM".
  const plain = (x: string): string => x.replace(/\s+/gu, ' ');
  const [text, its] = [plain(say), plain(says)];
  if (!isItsAct(text, as)) return false;
  const [itsDays, times] = [datesIn(its), timesIn(its)];
  const at = [...text.matchAll(EACH_SET)].map((m) => m.index);
  const parts = at.length < 2 ? [text] : at.map((from, i) => text.slice(from, at[i + 1]));
  return parts.every((part) => {
    const [days, told] = [datesIn(part), timesIn(part)];
    const isItsDay = days.length > 0 && days.every((d) => itsDays.some((x) => isPartOf(d, x)));
    return isItsDay && told.length > 0 && told.every((x) => times.some((y) => isSame(x, y)));
  });
}
/** What these words promise to somebody who has called. Null: nothing. */
export const owedIn = (say: string): 'message' | 'call_back' | null => {
  const plain = say.replace(/[’ʼ]/gu, "'");
  if (
    /\b(?:i'll|i will|we'll|we will|you'll) (?:\w+ )?(?:get back to|(?:call|ring|phone) (?:you )?back|be in touch|hear back)\b/iu.test(
      plain,
    )
  )
    return 'call_back';
  return /\b(?:i'll|i will|we'll|we will) (?:\w+ )?(?:pass (?:it|that|this|your message) (?:on|along)|take a message|leave a (?:note|message)|let (?:him|her|them|\p{L}+) know)\b/iu.test(
    plain,
  )
    ? 'message'
    : null;
};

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
  return j.signed === null ? unkept(r, plain, j) : unsigned(r, plain, j.signed, j);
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

/** To a caller nothing is said to be so that nobody has written down. Of an appointment code speaks the words itself. */
function unkept({ promise }: Reply, say: string, { way, stands = null }: Judge): string | null {
  if (way !== 'in' || promise?.kind === 'appointment' || promise?.kind === 'move') return null;
  if (claimsSet(say) && (stands === null || !repeats(say, stands)))
    return `Nothing is booked, moved or called off before it stands under "promise" with its "slot". Say no such thing, and name a time only to offer it or to ask.${stands === null ? '' : ` All that is done is this, and you may repeat it with its day and time: ${stands.says}`}`;
  if (
    promise !== undefined &&
    (daysIn(say).length > 0 || timesIn(say).length > 0) &&
    isLess(say, promise.what)
  )
    return 'You name a day or a time that is not under "promise". Write the same day and time into "what".';
  return null;
}
const isLess = (say: string, what: string): boolean =>
  (daysIn(say).length > 0 && daysIn(what).length === 0) ||
  (timesIn(say).length > 0 && timesIn(what).length === 0) ||
  isOther(say, what);

/** A time or a condition that is not on the sheet is agreed to by nobody but the owner. */
function unsigned(r: Reply, say: string, s: Signed, j: Judge): string | null {
  const spans = spansIn([s.asks, ...s.tells, ...s.mayAgree].join(' . '));
  const isOff = (text: string): boolean => timesIn(text).some((t) => !isWithin(t, spans));
  if (r.agrees.some((a) => s.mayAgree[a.line - 1] === undefined))
    return 'You have named a line that is not under “You may agree to”.';
  if (r.agrees.some((a) => isOff(a.what) || setsCondition(a.what)))
    return 'That is not on the sheet, so you must not agree to it. Say that you will get back to them, and put it under "left".';
  if (r.agrees.some((a) => isOther(say, a.what) || (timesIn(say).length === 0 && isOther(j.heard, a.what))))
    return 'What you say and what you write under "agrees" are not the same day and time. Say what was agreed, and write that.';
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
