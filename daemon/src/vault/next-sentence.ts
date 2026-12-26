import { ABOUT_A_VALUE } from '../redact/patterns.ts';
import { SAID_OF_IT, UNIT, cueOf } from './cues.ts';
import { goesOn } from './doubt.ts';
import type { Found, Kind } from './kinds.ts';
import { isClockOrSize } from './locks.ts';
import { isOrdinary, isPlainThing } from './ordinary.ts';
import { type Token, bare, endsClause, hasDigit, isAddress, isOdd, trimmed, wordSet } from './text.ts';

/*
 * "I have a new password for the airline. It is …": one sentence names a secret and says that there is a new one, and the
 * next one gives it. That one holds no word for a secret itself.
 */

/** Somebody has a new one, or it was changed. */
const IS_NEW =
  /(?<!\p{L})(?:new|changed|updated|set|reset|got|neue[nrs]?|geändert|gewechselt|bekommen|nuev[ao]|cambi(?:é|ado|ada)|puesto|nouveau|nouvelle|changé|nuov[ao]|cambiat[oa]|nov[ao]|mudei|alterei|nieuwe?|gewijzigd|veranderd)(?!\p{L})/iu;
/** "Now", "from today on": what can stand before the "it is". */
const FROM_NOW =
  '(?:(?:(?:and|so|now|today|currently|from (?:now|today) on|und|jetzt|ab (?:jetzt|heute|sofort)|y|ahora|desde (?:hoy|ahora)|et|maintenant|désormais|e|ora|adesso|da oggi|agora|nu|en),? )*)';
const IT_IS = new RegExp(
  `^${FROM_NOW}(?:(?:it|this|that)(?:['’]s| is)(?: it)?|its|it reads|the new one(?:['’]s| is)|here (?:it is|you go)|(?:es|er|sie|das neue) (?:ist|lautet|heißt)|(?:ahora |la nueva |el nuevo )es|es|c['’]est|(?:il|elle|le nouveau) est|(?:la nuova |ora |adesso )?è|(?:a nova |agora )?é|(?:het|de nieuwe|het nieuwe) is|(?:jetzt|heute|nun) (?:ist|lautet) (?:es|er|sie))(?: (?:now|jetzt|nun|ahora|maintenant|adesso|ora|agora|nu))?:?$`,
  'iu',
);
const MOST_LEAD = 6;
/** "Es" is Spanish for "is" and German for "it". */
const IN_SPANISH = /(?<!\p{L})(?:contraseñ|clave|código)/iu;

/** What somebody thinks of a new password, beyond the words that are said of any. */
const JUDGED = wordSet(
  'weird odd crazy dumb stupid ugly cute funny silly ridiculous insane absurd clever smart random complex complicated unique',
  'generic standard default ready live active valid invalid fiddly nasty mad genius nonsense garbage gibberish rubbish painful',
  'monster nightmare joke mess hassle pain progress perfect legit official mixed huge tiny personal',
  'kompliziert komisch doof blöd witzig mist quatsch schlimm furchtbar kommt steht liegt gilt geht gibt wird hat war',
  'complicada complicado rara raro fea feo tonta tonto larguísima compliqué bizarre nul moche complicata complicato strana',
  'strano brutta brutto complicada estranha ingewikkeld raar stom',
);
const isSaidOfIt = (w: string): boolean => ABOUT_A_VALUE.has(w) || SAID_OF_IT.has(w) || JUDGED.has(w);

/** The names of a secret that a sentence says there is a new one of, and none that asks or wishes. */
function named(
  text: string,
  list: readonly Token[],
): { kind: Kind; field: string; isNumber: boolean } | null {
  const [first, last] = [list[0], list.at(-1)];
  if (first === undefined || last === undefined || last.text.endsWith('?')) return null;
  if (!IS_NEW.test(text.slice(first.start, last.end))) return null;
  for (const t of list.toReversed()) {
    const cue = cueOf(bare(t.text));
    if (cue === undefined || !/^(?:login|code|wifi)$/.test(cue.kind) || cue.linked === true) continue;
    const isWifi = list.some((x) => /^(?:wi-?fi|wlan|hotspot)$/.test(bare(x.text)));
    const kind = cue.kind === 'login' && isWifi ? 'wifi' : cue.kind;
    return { kind, field: cue.field, isNumber: cue.want === 'number' };
  }
  return null;
}

/** So many words give the value in the sentence from `from`, or 0: "it is", "from today on it is". */
function leadIn(text: string, list: readonly Token[], from: number, before: string): number {
  for (let n = Math.min(MOST_LEAD, list.length - from - 1); n > 0; n--) {
    const said = text.slice(list[from]!.start, list[from + n - 1]!.end);
    if (!IT_IS.test(said) || (/^es$/i.test(said) && !IN_SPANISH.test(before))) continue;
    return n;
  }
  return 0;
}

export interface Gives {
  kind: Kind;
  field: string;
  isNumber: boolean;
  /** Where the value begins, and where its sentence ends, as places in the list. */
  from: number;
  to: number;
}
/** The sentences that give what the one before each of them has named. */
export function givesNext(text: string, list: readonly Token[]): Gives[] {
  const out: Gives[] = [];
  let [begin, before]: [number, [number, number] | null] = [0, null];
  for (const [i, t] of list.entries()) {
    const isLast = i === list.length - 1;
    if (!isLast && !endsClause(t) && !text.slice(t.end, list[i + 1]!.start).includes('\n')) continue;
    if (before !== null) {
      const [a, b] = before;
      const what = named(text, list.slice(a, b + 1));
      const lead = what === null ? 0 : leadIn(text, list, begin, text.slice(list[a]!.start, list[b]!.end));
      if (what !== null && lead > 0) out.push({ ...what, from: begin + lead, to: i });
    }
    [before, begin] = [[begin, i], i + 1];
  }
  return out;
}

const NUMBER = /^[#*]?\d(?:[\d-]*\d)?[#*]?$/;
/** The value itself, where it can be nothing else: one word that ends there or has an order behind it, or a number. */
export const nextSentence = (text: string, list: readonly Token[]): Found[] =>
  givesNext(text, list).flatMap((g) => valueAt(text, list, g));

function valueAt(text: string, list: readonly Token[], { kind, field, isNumber, from, to }: Gives): Found[] {
  const first = list[from]!;
  const value = trimmed(first);
  const said = text.slice(value.start, value.end);
  const isOver = from === to || /,$/.test(first.text) || goesOn(list, from + 1) !== null;
  const isNone =
    isAddress(said) ||
    /:\/\//.test(said) ||
    isClockOrSize(said) ||
    (!isNumber && isPlainThing(said)) ||
    UNIT.test(bare(list[from + 1]?.text ?? ''));
  if (isNone || !isOver) return [];
  const found: Found[] = [{ start: value.start, end: value.end, kind, field, by: 'word' }];
  if (NUMBER.test(said) && isNumber) return said.replace(/\D/g, '').length >= 3 ? found : [];
  if (isOdd(said)) return found;
  if (isNumber) return [];
  if (hasDigit(said) && said.length >= 4) return found;
  const isPlain = /^\p{L}[\p{L}'’-]{3,}$/u.test(said);
  return isPlain && !isOrdinary(said) && !isSaidOfIt(bare(first.text)) ? found : [];
}

/** Whether a message ends with such a sentence, so that the next message can give the value. */
export function namesNew(text: string, list: readonly Token[]): boolean {
  const from = list.findLastIndex(
    (t, i) => i < list.length - 1 && (endsClause(t) || text.slice(t.end, list[i + 1]!.start).includes('\n')),
  );
  return named(text, list.slice(from + 1)) !== null;
}
/** "It is …", or one made-up word and nothing else, in the message after that one. */
export function nextMessage(
  text: string,
  list: readonly Token[],
  { kind, field, isNumber }: Pick<Gives, 'kind' | 'field' | 'isNumber'>,
): Found[] {
  const lead = leadIn(text, list, 0, field === 'password' ? 'contraseña' : 'código');
  const [first] = list;
  if (first === undefined || (lead === 0 && (list.length > 1 || !isOdd(trimmed(first).text)))) return [];
  const end = list.findIndex((t, i) => i >= lead && endsClause(t));
  return valueAt(text, list, { kind, field, isNumber, from: lead, to: end < 0 ? list.length - 1 : end });
}
