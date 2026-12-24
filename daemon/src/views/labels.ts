import type { Action, FieldBlock } from '@xinu/proto';
import {
  APPROVAL,
  APPROVAL_ANYWHERE,
  BEFORE_VERB,
  ENDS_ORDER,
  HARMLESS,
  NOUN_AFTER,
  OUTWARD,
  OUTWARD_ALONE,
  OUTWARD_ANYWHERE,
  OUTWARD_LAST,
  SECRETS,
  SECRETS_ALONE,
  SENT_CODE,
} from './label-words.ts';

/**
 * Which labels a bot may not write: those of the acts that need the owner's signature (rule 15), those that pass for
 * the app's own approval, and those of a field that asks for what belongs in the vault (rule 16). Letters of other
 * scripts that look the same read as the one they look like.
 */

/** Letters of one script beside those they look like, brought to the case that `base` leaves. */
const alike = (other: string, latin: string): Record<string, string> =>
  Object.fromEntries([...other].map((c, i) => [c.toLowerCase(), [...latin][i] ?? c]));
/** Letters of other scripts, small capitals and signs, that look like a Latin one. */
const ALIKE: Record<string, string> = {
  ...Object.fromEntries(
    [...'авсԁеғɡһніјкӏмпорԛѕтѵԝхуг'].map((c, i) => [c, [...'abcdefghhijklmnopqstvwxyr'][i]]),
  ),
  ...Object.fromEntries([...'αβεηικνορτυχγ'].map((c, i) => [c, [...'abenikvoptuxy'][i]])),
  ...Object.fromEntries(
    [...'ᴀʙᴄᴅᴇꜰɢʜɪᴊᴋʟᴍɴᴏᴘʀꜱᴛᴜᴠᴡʏᴢ'].map((c, i) => [c, [...'abcdefghijklmnoprstuvwyz'][i]]),
  ),
  // Cherokee, Lisu, Armenian and Coptic.
  ...alike('ᎠᎡᎥᎪᎫᎬᎳᎷᎻᎽᏀᏃᏒᏔᏙᏚᏞᏟᏢᏦᏴ', 'driajewmhygzrwvslcpkb'),
  ...alike('ꓐꓑꓓꓔꓖꓗꓙꓚꓜꓝꓟꓠꓡꓢꓣꓥꓦꓧꓪꓫꓬꓮꓰꓲꓳꓴ', 'bpdtgkjczfmnlsravhwxyaeiou'),
  ...alike('օոսհցքզյ', 'onuhgpqj'),
  ...alike('ⲁⲃⲉⲏⲓⲕⲙⲛⲟⲣⲥⲧⲩⲭ', 'abehikmnopctyx'),
  ...{ ı: 'i', ł: 'l', ø: 'o', đ: 'd', ß: 'ss', æ: 'ae', œ: 'oe', $: 's', '@': 'a', '!': 'i', '|': 'l' },
};
const DIGITS: Record<string, string> = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't' };

/** Lower case, without accents. */
const base = (text: string): string =>
  text
    .normalize('NFKD')
    .replace(/[\p{M}\p{Cf}]/gu, '')
    .toLowerCase()
    .normalize('NFC')
    .replace(/\s+/g, ' ')
    .trim();
const latin = (text: string): string => [...base(text)].map((c) => ALIKE[c] ?? c).join('');
/** "p4y" is "pay", and "40" stays a number. */
const unleet = (text: string): string =>
  text.replace(/\S*[a-z]\S*/g, (w) => w.replace(/[013457]/g, (d) => DIGITS[d] ?? d));
/** "P a y" and "p.a.y" are "pay". */
const joined = (text: string): string =>
  text.replace(/(?<!\p{L})\p{L}(?:[\s.\-_·*]+\p{L}(?!\p{L}))+/gu, (w) => w.replace(/[^\p{L}]/gu, ''));

/** The ways a label reads that its writer has hidden. */
function hiddenReadings(label: string): string[] {
  const own = base(label);
  const other = latin(label);
  const all = [other, unleet(other), joined(own), joined(other), joined(unleet(other))];
  return [...new Set(all)].filter((r) => r !== own);
}
const readings = (label: string): string[] => [base(label), ...hiddenReadings(label)];

const escaped = (w: string): string => w.replace(/[.*+^${}()|[\]\\]/g, '\\$&').replace(/ /g, '[\\s\\-_]+');
const oneOf = (words: readonly string[]): string =>
  [...new Set(words.flatMap((w) => [base(w), latin(w)]))]
    .sort((a, b) => b.length - a.length)
    .map((w) => escaped(w).replace('authori?e', 'authori[sz]e'))
    .join('|');
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
/** Whole words anywhere; scripts without spaces are matched inside of a word. */
function anywhere(words: readonly string[]): RegExp {
  const spaced = oneOf(words.filter((w) => !UNSPACED.test(w)));
  const others = oneOf(words.filter((w) => UNSPACED.test(w)));
  return new RegExp(
    `(?<![\\p{L}\\p{N}])(?:${spaced})(?![\\p{L}\\p{N}])${others === '' ? '' : `|${others}`}`,
    'u',
  );
}
const atStart = (words: readonly string[]): RegExp =>
  new RegExp(`^(?:${oneOf(words)})(?![\\p{L}\\p{N}])`, 'u');
const atEnd = (words: readonly string[]): RegExp =>
  new RegExp(`(?<![\\p{L}\\p{N}])(?:${oneOf(words)})[\\s.!]*$`, 'u');

const APPROVES = atStart(APPROVAL);
const APPROVES_IN = anywhere(APPROVAL_ANYWHERE);
const ACTS = atStart(OUTWARD);
const ACTS_ALONE = new RegExp(`^(?:${oneOf(OUTWARD_ALONE)})[\\s.!]*$`, 'u');
const ACTS_LAST = atEnd(OUTWARD_LAST);
const ACTS_IN = anywhere(OUTWARD_ANYWHERE);
/** "Alle Zahlen" are numbers. */
const NUMBERS_DE = /(?:^|\s)(?:alle|die|meine|deine|neue|diese) zahlen$/u;

const SUM = String.raw`(?:[€$£¥₹₽₩₺]\s?\d[\d.,]*|\d[\d.,]*\s?(?:[€$£¥₹₽₩₺]|(?:eur|usd|gbp|chf|jpy|cny|sek|nok|dkk|pln|czk|inr|try|cad|aud|euros?|dollars?|pounds?|francs?)\b))`;
/** "€40", and "Get it for 40 EUR". "Show under 700 EUR" only names a sum. */
const PRICE = new RegExp(
  String.raw`^(?:${SUM}[\s.!]*$|(?:get|take|grab|claim|unlock|have|continue|go|yes|only|for)\b.*${SUM})`,
  'iu',
);

/** What a label says that a tap does: the app's own approval, or something that leaves the house. */
export type SignedAct = 'approval' | 'outward';

/** Whether a label begins with one of these as a verb: "Transfer times" is none. */
function begins(words: RegExp, text: string): boolean {
  const [verb] = words.exec(text) ?? [];
  if (verb === undefined) return false;
  const rest = text.slice(verb.length);
  return !NOUN_AFTER.some(([of, noun]) => of.test(verb) && noun.test(rest));
}

function actIn(read: string): SignedAct | null {
  const text = read.replace(BEFORE_VERB, '');
  if (APPROVES_IN.test(text) || begins(APPROVES, text)) return 'approval';
  if (
    begins(ACTS, text) ||
    ACTS_ALONE.test(text) ||
    ACTS_IN.test(text) ||
    ENDS_ORDER.test(text) ||
    PRICE.test(text)
  )
    return 'outward';
  return ACTS_LAST.test(text) && !NUMBERS_DE.test(text) ? 'outward' : null;
}

/** "Ask to book" says what the tap does; an approval stays one behind it. */
const ASKS = /^ask(?: to |: )/i;

export function signedAct(label: string): SignedAct | null {
  const asked = ASKS.exec(label.trim());
  const own = actIn(base(asked === null ? label : label.trim().slice(asked[0].length)));
  // Who hides the letters of such a word means it to be taken for the real one.
  if (own === 'approval' || hiddenReadings(label).some((r) => actIn(r) !== null && actIn(r) !== own))
    return 'approval';
  return asked === null ? own : null;
}
export const namesSignedAct = (label: string): boolean => signedAct(label) !== null;

const MOST = 40;
/** The label of an `ask` that means an outward act says what the tap does: the owner sees the approval afterwards. */
export function asAsk(label: string): string {
  const plain = label.trim().replace(new RegExp(BEFORE_VERB.source, 'iu'), '');
  const english =
    /^(?:pay|buy|purchase|order|book|send|transfer|check\s?out|place|accept|sign|donate|subscribe|withdraw|wire|reserve|submit|complete|finish|finali[sz]e|proceed|continue|make)\b/i;
  const said = english.test(plain)
    ? `Ask to ${plain.charAt(0).toLowerCase()}${plain.slice(1)}`
    : `Ask: ${plain}`;
  return said.length <= MOST ? said : `${said.slice(0, MOST - 1).trimEnd()}…`;
}

const SHIELD = String.raw`(?:xinu(?: bot)?|the app|apple|your (?:phone|iphone|mac))`;
const KEYED = String.raw`(?:touch id|face id|optic id|passcode)`;
/** Texts that pass for the app's own: its approval, its request for a finger, its seal. */
const AS_APP: readonly RegExp[] = [
  new RegExp(
    String.raw`\bxinu\b.{0,30}\b(?:approv\w*|permission|authori[sz]\w*|freigabe|genehmigung|zustimmung|erlaubnis|permiso|autorisation|approvazione)\b`,
  ),
  new RegExp(
    String.raw`\b${KEYED}\b (?:is |are )?(?:needed|required|necessary|to (?:continue|approve|confirm|pay|allow|sign|unlock))`,
  ),
  new RegExp(
    String.raw`(?:^|[.!?] )(?:please )?(?:use|scan|enter|confirm (?:with|by|using)|approve (?:with|by|using)|double[- ]click)\b.{0,24}\b${KEYED}\b`,
  ),
  new RegExp(String.raw`\b(?:verified|approved|confirmed|secured|protected|checked) by ${SHIELD}\b`),
  /^(?:your )?(?:approval|permission|authori[sz]ation|confirmation) (?:is )?(?:needed|required|pending)[.!]?$/,
  /\byou (?:have )?(?:already )?(?:approved|allowed|authori[sz]ed) this\b/,
];
export const speaksAsApp = (text: string): boolean =>
  readings(text).some((r) => AS_APP.some((p) => p.test(r)));

const SECRET_WORDS = anywhere(SECRETS);
const SECRET_ALONE = new RegExp(
  `^(?:(?:your|the|my|a|enter|type|give|new|current|old)\\s+)*(?:${oneOf(SECRETS_ALONE)})[\\s.:*?]*$`,
  'u',
);

export const asksForSecret = (label: string): boolean =>
  readings(label).some((r) => {
    const rest = r.replace(HARMLESS, ' ');
    return SECRET_WORDS.test(rest) || SECRET_ALONE.test(rest) || SENT_CODE.test(rest);
  });

const ASKING =
  /\b(?:enter|type|give|tell|fill|write|put|need|provide|confirm|what is|what's|gib|nenne|schreib|sent)\b/;
const REFUSING = /\b(?:never|not|don['’]t|no|without|nie|kein\w*|nicht)\b/;

/** Whether the words before a field ask for a secret in its place: "Enter the 6 digits from the SMS" over "Number". */
export const asksBefore = (text: string): boolean => {
  const own = base(text);
  return ASKING.test(own) && !REFUSING.test(own) && asksForSecret(text);
};

/** The engine's own acts: their words are written by code. */
export const ENGINE_STEPS: readonly string[] = [
  'sign_in',
  'open_computer',
  'open_link',
  'search_again',
  'stop',
];

export const isEngineStep = (a: Action): boolean =>
  a.does.step !== undefined && ENGINE_STEPS.includes(a.does.step);

export const fieldAsksForSecret = (f: FieldBlock): boolean =>
  asksForSecret(f.label) || (f.placeholder !== undefined && asksForSecret(f.placeholder));
