import { isEnough, likenessOfPlaces, placeOf } from './look-alike.ts';

/** What a text from outside wants of the owner that a false friend wants, too. */
export type Want = 'code' | 'bank' | 'money' | 'sign_in';

const NEAR = '[^.!?\\n]{0,60}';
const either = (a: string, b: string): RegExp =>
  new RegExp(`(?:${a})${NEAR}(?:${b})|(?:${b})${NEAR}(?:${a})`, 'i');

const GIVE = String.raw`\b(?:send|give|tell|share|forward|read|reply|text|need|enter|confirm|provide|what(?:'s| is))\b`;
const SECRET = String.raw`\b(?:(?:verification|security|sign-?in|log-?in|one[- ]time|access|sms|recovery|backup|confirmation|(?:six|6)[- ]digit) (?:codes?|keys?|phrases?)|codes? (?:you|that|we|i) (?:just )?(?:got|get|sent|received)|passwords?|passcodes?|pass ?phrases?|seed phrases?|recovery (?:keys?|phrases?)|pins?|2fa|otp)\b`;
const ACCOUNT = String.raw`\b(?:bank(?:ing)?(?: account)? details|bank account|account (?:number|details)|iban|routing number|sort code|payment details|wire instructions|payee)\b`;
const CHANGED = String.raw`\b(?:new|changed?|changing|updated?|different|switched|instead|no longer|replaces?)\b`;
const PAY = String.raw`\b(?:pay|wire|transfer|send|buy|purchase|settle|lend)\b`;
const SUM = String.raw`(?:[$€£]\s?\d|\b\d[\d.,]*\s?(?:dollars|euros?|pounds|usd|eur|gbp|k)\b|\b(?:money|payment|funds|invoice|gift ?cards?|bitcoin|crypto|usdt)\b)`;
const HURRY = String.raw`\b(?:urgent(?:ly)?|immediately|right away|right now|asap|today|within (?:the|an?|\d+) (?:hours?|minutes?)|before (?:noon|midnight|tonight)|emergency|don'?t (?:tell|call|mention)|do not (?:tell|call|mention)|keep (?:this|it) (?:between us|quiet|confidential))\b`;
const ENTER = String.raw`\b(?:sign|log)[- ]?in\b|\bverify (?:your|the) (?:account|identity)\b|\bconfirm your (?:account|identity|details)\b|\baccount (?:is |was |has been |will be )?(?:locked|suspended|limited|closed)\b`;

const [ASKS_SECRET, NEW_BANK, HAS_SUM] = [either(GIVE, SECRET), either(CHANGED, ACCOUNT), either(PAY, SUM)];
const IN_HURRY = new RegExp(HURRY, 'i');
const ENTERS = new RegExp(ENTER, 'i');
/** "Do not share this code with anybody" stands under every real one. */
const NEVER = /\b(?:never|do not|don'?t|not) (?:ever )?(?:share|give|send|tell|forward|ask)\b[^.!?\n]*/gi;
/** "The account number has not changed" names none that is new. */
const SAME = /(?:\b(?:not|never|no|nothing)\b|n't\b)[^.!?\n]{0,30}\bchang(?:e|es|ed|ing)\b/gi;
const LINK = /https?:\/\/([^\s/?#<>"')\]]+)/gi;

/** What it asks for, by plain words of English. It decides nothing alone: who asks is what makes it odd. */
export function wantsIn(subject: string, text: string): Want[] {
  const all = `${subject}.\n${text}`.normalize('NFKC').replaceAll(/[\u2018\u2019]/g, "'");
  const asked = all.replaceAll(NEVER, ' ');
  const wants: [Want, boolean][] = [
    ['code', ASKS_SECRET.test(asked)],
    ['bank', NEW_BANK.test(all.replaceAll(SAME, ' '))],
    ['money', HAS_SUM.test(all) && IN_HURRY.test(all)],
    ['sign_in', ENTERS.test(all) && all.search(LINK) >= 0],
  ];
  return wants.flatMap(([w, is]) => (is ? [w] : []));
}

/** So many places of one text are looked at, each once. A letter with more is a list of links. */
const MOST_PLACES = 500;
/**
 * The first link of a text that leads to a place which looks like one of these and is none of them. `asks`: the text wants
 * the owner to sign in, so a place that only has the same word in its name counts, too.
 */
export function falseLink(
  text: string,
  known: readonly string[],
  asks = false,
): { host: string; like: string } | null {
  const hosts = new Set<string>();
  for (const [, raw = ''] of text.matchAll(LINK)) {
    if (hosts.size === MOST_PLACES) break;
    const host = raw
      .slice(raw.lastIndexOf('@') + 1)
      .replace(/:\d+$/, '')
      .toLowerCase();
    hosts.add(host);
  }
  if (hosts.size === 0) return null;
  const places = [...new Set(known)].map((name) => ({ name, place: placeOf(name) }));
  for (const host of hosts) {
    const place = placeOf(host);
    if (places.some(({ name }) => host === name || host.endsWith(`.${name}`))) continue;
    const like = places.find((k) => isEnough(likenessOfPlaces(place, k.place), asks));
    if (like !== undefined) return { host, like: like.name };
  }
  return null;
}
