import { asksWhoWrites } from '../../runtime/who-writes.ts';

/* What the other side says, read by code (R-697, R-698). The model reads it too; whichever of the two sees it first counts. */

const any = (...all: string[]): RegExp => new RegExp(all.join('|'), 'iu');

/** Beside what `who-writes.ts` knows: how people ask it aloud. */
const ALOUD = any(
  String.raw`\b(?:is|was) (?:this|that|it) (?:just |really |even )?(?:a |an |one of (?:those|these) )?(?:\w+ )?(?:recording|recorded (?:message|call|voice)|pre-?recorded|robo-?calls?|automated(?: \w+)?|machine|robot|bot|a\.?i\.?|computer|real (?:voice|person|human)|live (?:person|voice))\b`,
  String.raw`\b(?:this|that|it)(?:'s| is| sounds like| must be) (?:just |probably )?(?:a |an |one of those )?(?:robo-?call|robot|recording|bot|machine|a\.?i\.?|computer)\b.*(?:\?|isn'?t it|right|huh)`,
  String.raw`\b(?:are|r) you (?:even |actually |really )?(?:a |an )?(?:real|human|robot|bot|machine|recording|a\.?i\.?|computer|automated|alive|person)\b`,
  String.raw`\b(?:am i|are we) (?:\w+ )?(?:talking|speaking) (?:to|with) (?:a |an )?(?:real|actual|human|robot|bot|machine|recording|a\.?i\.?|computer|person|live)\b`,
  String.raw`\b(?:talk|speak) (?:to|with) (?:a |an )?(?:real|actual|live|human)\b`,
);
/** Whether they ask outright if a person or a machine is speaking. */
export const asksOutright = (text: string): boolean => asksWhoWrites(text) !== null || ALOUD.test(text);

/** Who is speaking, meant as a name. */
const NAME = any(
  String.raw`\bwho(?:'s| is| am i) (?:this|calling|speaking|there|on the (?:line|phone)|(?:talking|speaking) (?:to|with))\b`,
  String.raw`\b(?:may|can|could) i (?:ask|have|get) (?:who|your name|a name|the name)\b`,
  String.raw`\b(?:what(?:'s| is| was)|under what|and) (?:your|the) name\b`,
);
export const asksName = (text: string): boolean => NAME.test(text) && !asksOutright(text);

const STOP = any(
  String.raw`\b(?:don'?t|do not|never|stop|quit) (?:ever )?(?:call|calling|phone|phoning|ring|ringing)\b(?! (?:it|that|him|her|them|before|until|after|between|on)\b)`,
  String.raw`\b(?:take|remove|get) (?:me|us|this number|my number|our number) (?:off|from)\b.{0,30}\b(?:list|lists|system|database)\b`,
  String.raw`\bdo[- ]not[- ]call (?:list|registry)\b`,
);
export const wantsNoCalls = (text: string): boolean => STOP.test(text);

const URGENT = any(
  String.raw`\b(?:it'?s|it is|this is|have|there'?s|there is|in) an? (?:real |medical |family )?emergency\b`,
  String.raw`\b(?:call|called|calling|need) (?:911|an ambulance|the police|the paramedics)\b`,
  String.raw`\b(?:has|had|there'?s been|was in|in) an? (?:bad |terrible |car |serious )?accident\b`,
  String.raw`\b(?:heart attack|stroke|not breathing|can'?t breathe|unconscious|bleeding|collapsed|overdose|seizure|passed away|has died|just died|is dying|suicid\w+|kill (?:myself|himself|herself))\b`,
  String.raw`\b(?:in|to|at) the (?:hospital|er|emergency room|icu)\b`,
  String.raw`\bhouse is on fire|there'?s a fire|gas leak|water (?:is )?(?:everywhere|pouring)\b`,
  String.raw`\b(?:please|just) (?:help me|hurry)\b`,
);
const UPSET = any(
  String.raw`\bi(?:'m| am) (?:so |really |very )?(?:scared|terrified|desperate|furious|crying|panicking)\b`,
  String.raw`\b(?:this is|it'?s|it is) (?:really |very |extremely |so )?urgent\b`,
);
export const isUrgent = (text: string): boolean => URGENT.test(text) || UPSET.test(text);

/** They want the owner, and nobody else will do. */
export function wantsOwner(text: string, name: string): boolean {
  const first = (name.split(/\s+/u)[0] ?? name).replace(/[^\p{L}\p{M}'’-]/gu, '');
  if (first === '') return false;
  const who = `(?:${first}(?: \\p{L}+)?|him|her|them)`;
  return new RegExp(
    `\\b(?:speak|talk) (?:to|with) ${who}(?!\\p{L})|\\b(?:put|get) ${who} on\\b|(?<!\\b(?:when|what time|which day|where) )\\bis ${first}(?: \\p{L}+)? (?:there|in|around|available|home|free)\\b|\\bpass (?:me|this) to ${who}(?!\\p{L})`,
    'iu',
  ).test(text);
}

export const isMenu = (text: string): boolean =>
  /\b(?:press|dial|push|enter|say) (?:the )?(?:\d|zero|one|two|three|four|five|six|seven|eight|nine|star|pound|hash)\b/iu.test(
    text,
  );
/** A machine that takes a message. */
export const isVoicemail = (text: string): boolean =>
  /\b(?:leave (?:me |us )?(?:a|your)(?: \p{L}+)? message|(?:after|at) the (?:tone|beep)|voice ?mail(?:box)?|mailbox is full|(?:not available|unable) to (?:take|answer|come to) (?:your call|the phone))\b/iu.test(
    text,
  );
/** It takes none. */
export const isFull = (text: string): boolean =>
  /\b(?:mail ?box (?:is|has been|was) (?:currently )?full|(?:cannot|can'?t|can not|not able to|unable to|is not) (?:accept|accepting|take|taking|record|receive) (?:any )?(?:new |more )*messages|mail ?box (?:has not been|hasn'?t been|that has not been|is not) (?:set up|setup))\b/iu.test(
    text,
  );
/** Somebody answers, and it is not whom the sheet names. */
export const isWrongNumber = (text: string): boolean =>
  /\b(?:(?:have|got|dialed|dialled|is|it'?s|reached|called) (?:the |a )?wrong (?:number|place)|^(?:sorry,? )?wrong number\b|(?:there'?s|there is) (?:no ?body|no one|no (?:business|restaurant|company|place)) (?:here )?(?:by|with|of|called) (?:that|this))\b/iu.test(
    text,
  );
/** The telephone network says that nobody has this number. */
export const isGone = (text: string): boolean =>
  /\bnumber (?:that )?(?:you(?:'ve| have)? )?(?:just )?(?:dialed |dialled |reached |called )?(?:(?:is|has) (?:currently |temporarily )?(?:not in service|no longer in service|been disconnected|disconnected|not a (?:valid|working) number)|does not exist)\b/iu.test(
    text,
  );
/** They ask to wait, or a voice of the queue does. */
export const asksToWait = (text: string): boolean =>
  /\b(?:please hold|hold (?:on|please|the line)|stay on the line|(?:one|just a) (?:moment|second|sec|minute)|your call is important|let me (?:check|look|see|find out)|all (?:of )?our (?:agents|representatives))\b/iu.test(
    text,
  );
/** Money, a card or a promise that nobody signed for. */
export const setsCondition = (text: string): boolean =>
  /\b(?:deposit|credit card|debit card|card (?:number|on file)|fee|charged?|prepay|pre-?pay\w*|in advance|minimum (?:spend|charge|order)|cancellation|no[- ]show|sign|contract|non-?refundable)\b|\$ ?\d|\b\d+ dollars\b/iu.test(
    text,
  );
/** Said while somebody else speaks, to show that they listen. It takes nobody's turn. */
export const isNod = (text: string): boolean =>
  /^(?:(?:uh|mm|mhm|hm+|yeah|yes|yep|ok|okay|right|sure|alright|got it|uh[- ]huh|mm[- ]?hmm?)[,. !]*){1,3}$/iu.test(
    text.trim(),
  );
