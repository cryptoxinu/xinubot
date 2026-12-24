import { ABOUT_A_VALUE } from '../redact/patterns.ts';
import { reading } from '../redact/remembered.ts';
import { LINK, OTHER_AFTER, OTHER_BEFORE, SAID_OF_IT, UNIT, cueOf } from './cues.ts';
import { asks, isMeasure } from './locks.ts';
import { CHANGED, INTO, REMARK, STATE } from './phrases.ts';
import {
  type Token,
  NUMBER_WORDS,
  bare,
  endsClause,
  isNumber,
  isOdd,
  isStrong,
  tokens,
  wordSet,
} from './text.ts';

/*
 * What a second reader should see before a provider does (R-312, step 4): every message with a word for a secret, with
 * or without a digit, except in the forms that are clearly none. The reader costs half a second and no money.
 */

const at = (list: readonly Token[], i: number): string => bare(list[i]?.text ?? '');

/** Names of secrets that the rules know only in longer forms. */
const MORE =
  /(?<!\p{L})(?:gift ?cards?|voucher|gutschein\p{L}*|geschenkkarte|(?:magic|secret|safe|code) ?word|losungswort|codewort|palabra (?:clave|secreta|mágica)|mot secret|parola|(?:security|secret) (?:question|answer)|sicherheitsfrage|(?:recovery|seed|backup|twelve|twenty-four) (?:words?|phrase|codes?|key)|set-?up (?:key|code)|(?:membership|member|loyalty|rewards?|customer|frequent flyer|airline|policy|account|passport|licen[cs]e|insurance|id|serial|card) (?:number|no|nr|id)|(?:mitglieds|kunden|versicherungs|sozialversicherungs|steuer|ausweis|konto|karten)-?(?:nummer|nr)|número de (?:socio|cliente|cuenta|pasaporte|tarjeta|la seguridad social)|dni|pasaporte|personalausweis|reisepass|numéro de|codice fiscale|back of (?:the|my) card|on the back|dial|combination)(?!\p{L})/iu;

/** What is told of a secret without giving it. */
const TOLD = wordSet(
  'expired expires changed change reset lost forgot forgotten forget works worked working stopped fails failed needs need',
  'rejected refused accepted asked saved updated update leaked stolen shared strong weak policy rules managers manager',
  'funktioniert geändert ändern vergessen abgelaufen verloren falsch zurücksetzen gesperrt läuft gilt stimmt klappt',
  'funciona sirve cambió cambiar cambiado olvidé olvidado caduca caducó caducada mal perdido vence',
  'marche fonctionne changé oublié expiré perdu expire fonctionnait funziona cambiata dimenticato scaduta scade persa',
  'cambia cambiar cambié spinnt soon better leaky expiring create choose pick',
  'esqueci expirou mudou werkt vergeten verlopen gewijzigd runs photo photos renewed renew applied pickup',
);
const isTold = (w: string): boolean =>
  TOLD.has(w) || ABOUT_A_VALUE.has(w) || SAID_OF_IT.has(w) || OTHER_AFTER.has(w) || STATE.has(w);

const isValueLike = (t: Token): boolean =>
  isOdd(t.text) || isNumber(t.text) || NUMBER_WORDS.has(bare(t.text)) || /^[#*]?\d+[#*]?\W?$/.test(t.text);
/** A year, a price, a time, a size. */
const isPlainNumber = (list: readonly Token[], i: number): boolean =>
  /^(?:19|20)\d\d\W?$/.test(list[i]?.text ?? '') ||
  list[i] === undefined ||
  isMeasure(list, i, i) ||
  UNIT.test(at(list, i + 1)) ||
  /^[$€£]/.test(list[i].text) ||
  /^(?:worth|costs?|about|around|over|under|nearly|almost|kostet|cuesta|coûte|costa|boarding)$/.test(
    at(list, i - 1),
  ) ||
  (/^(?:an?|per|im|al|par|pro)$/.test(at(list, i + 1)) &&
    /^(?:month|year|week|day|monat|jahr|mes|año|mois|an|mese|anno)$/.test(at(list, i + 2))) ||
  /^(?:this|each|every)$/.test(at(list, i + 1));
/** "I don't know the password", "el código no me llega". */
const DENIED = /^(?:no|not|never|nicht|nie|kein|ne|pas|non|não|niet|geen|sé)$|n['’]t$/;

/** The words of the sentence that the word at `i` stands in. */
function clause(list: readonly Token[], i: number): [number, number] {
  let [from, to] = [i, i];
  while (from > 0 && i - from < 25 && !endsClause(list[from - 1]!)) from--;
  while (to + 1 < list.length && to - i < 25 && !endsClause(list[to]!)) to++;
  return [from, to];
}
const IS = /^(?:is|are|was|were|ist|es|está|est|è|é)$/;
const OFTEN =
  /^(?:keys?|tokens?|question|wi-?fi|wlan|secret|account|customer|id|tax|insurance|sort|routing|serial|codes?|código|clave)$/;
/** Whether the word for a secret at `i` stands in a sentence that says something else of it, or asks for it. */
function isClearlyNone(list: readonly Token[], i: number): boolean {
  const [from, to] = clause(list, i);
  const isGiven = list.slice(from, to + 1).some((t, k) => isValueLike(t) && !isPlainNumber(list, from + k));
  if (OTHER_BEFORE.has(at(list, i - 1)) || OTHER_AFTER.has(at(list, i + 1))) return true;
  if (isGiven) return false;
  if (asks(list, i)) return true;
  if (
    /^(?:an?|any|no|every|ein|eine|kein|keine|una?|une|een|geen|strong|new)$/.test(at(list, i - 1)) &&
    !/:$/.test(list[i]!.text)
  )
    return !list.slice(i + 1, to + 1).some((t) => LINK.test(bare(t.text)));
  // "We changed the password to rhubarb."
  const into = from + list.slice(from, to).findIndex((t, k) => k > 0 && INTO.test(bare(t.text)));
  const isInto = into > from && list.slice(from, into).some((t) => CHANGED.test(bare(t.text)));
  if (isInto && !REMARK.has(at(list, into + 1)) && !isTold(at(list, into + 1))) return false;
  // A word that also means much else says nothing alone: "piano keys", "question 12", "the wifi here".
  const said = list.slice(from, to + 1).map((t) => bare(t.text));
  const isLinked = list.slice(i, to + 1).some((t) => /[:=]$/.test(t.text) || IS.test(bare(t.text)));
  if (!isLinked && (OFTEN.test(at(list, i)) || said.some((w) => TOLD.has(w)))) return true;
  const rest = list.slice(i + 1, to + 1).map((t) => bare(t.text));
  if (rest.length === 0) return true;
  if (list.slice(from, to + 1).some((t) => DENIED.test(bare(t.text)))) return true;
  // "const id = 482130;", "id rather"
  if (
    at(list, i) === 'id' &&
    !/^(?:my|the|card|tax|national|state|member|passport|medicare)$/.test(at(list, i - 1))
  )
    return true;
  const link = rest.findIndex((w) => IS.test(w));
  if (link >= 0 && isPlainNumber(list, i + link + 2)) return true;
  return isTold(rest[link + 1] ?? '') || (link < 0 && rest.some((w) => TOLD.has(w)));
}

/** A message in which a second reader should look for what the rules missed. */
export const suspect = (text: string): boolean => reading(() => isSuspect(text));
function isSuspect(text: string): boolean {
  const list = tokens(text.replace(/\[(?:vault|removed): [^\][\n]{0,400}\]/g, (m) => '.'.repeat(m.length)));
  if (list.some((t) => isStrong(t.text))) return true;
  if (MORE.test(text) && !/\?\s*$/.test(text)) {
    const near = list.some((t, i) => isValueLike(t) && !isPlainNumber(list, i));
    if (near || /(?<!\p{L})(?:is|are|ist|lautet|es|son|est|è|sono|é)(?!\p{L})|:/iu.test(text)) return true;
  }
  return list.some((t, i) => {
    const cue = cueOf(bare(t.text));
    if (cue === undefined) return false;
    if (cue.place === true) {
      const [from, to] = clause(list, i);
      return list
        .slice(from, to + 1)
        .some((x, k) => isValueLike(x) && !isPlainNumber(list, from + k) && !/^\d{1,2}\W?$/.test(x.text));
    }
    return !isClearlyNone(list, i);
  });
}
