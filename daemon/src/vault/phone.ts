import { type Token, bare, endsClause } from './text.ts';

/** Words beside a number that somebody can be reached on. */
const REACHED =
  /^(?:numbers?|call(?:s|ed|ing)?|ring|rang|phone|phones|telephone|tel|reach|contact|text|sms|whatsapp|hotline|helpline|nummer|rufnummer|anrufen|ruf|rufen|telefon|erreichbar|número|llamar?|llame|teléfono|móvil|numéro|appel(?:er|le|ez)|téléphone|numero|chiamare?|chiama|telefono|ligar|liga|telefone|bel|bellen)$/;
/** Words that say that a number is a code all the same. */
const NAMES_A_CODE =
  /^(?:\p{L}*codes?|\p{L}*pins?|pincode|passcodes?|passwords?|\p{L}*passwor[dt]|combo|combination|kombination|código|codice|clave|contraseña|digicode|senha)$/u;
const FEWEST = 7;
const MOST = 15;

/** "0800 5550199", "555-0142", "020 7946 0958": how a telephone number is written, and hardly ever a code. */
export const hasPhoneForm = (said: string): boolean =>
  /^(?:\+|00|0[1-9]|0?800)[\d ()/-]{6,}$/.test(said) || /^(?:\(?\d{3}\)?[ -])?\d{3}[ -]\d{4}$/.test(said);

/**
 * "The alarm company is …, their number is 0800 5550199", "ring the alarm people on 5550142": a number as long as one of
 * a telephone, in a sentence that speaks of calling and names no code.
 */
export function isPhone(text: string, list: readonly Token[], at: { start: number; end: number }): boolean {
  const said = text.slice(at.start, at.end);
  const digits = said.replace(/\D/g, '').length;
  if (digits < FEWEST || digits > MOST || !/^[+(]?[\d ()/-]+$/.test(said)) return false;
  let from = list.findIndex((t) => t.end > at.start);
  let to = list.findLastIndex((t) => t.start < at.end);
  if (from < 0 || to < 0) return false;
  for (let n = 0; n < 14 && from > 0 && !endsClause(list[from - 1]!); n++) from--;
  for (let n = 0; n < 8 && to + 1 < list.length && !endsClause(list[to]!); n++) to++;
  const near = list.slice(from, to + 1).map((t) => bare(t.text));
  return near.some((w) => REACHED.test(w)) && !near.some((w) => NAMES_A_CODE.test(w));
}
