import { hasDigit } from './text.ts';

/*
 * A time and a while beside the word for a secret: "the alarm goes off at six fifteen", "change my password, its been a
 * year". Four figures in one can be both, so they are left to who reads the rest of the sentence.
 */

const LEADS =
  /^(?:at|on|by|until|till|since|around|about|been|after|before|um|ab|bis|seit|am|gegen|nach|vor|a las?|desde|hasta|sobre|à|vers|depuis|alle|dalle|fino)\s+\S/iu;
/** What is left of "its been a year" when only the end of it is taken. */
const WHILE =
  /^(?:an? |one |ein(?:e|en)? |una? |une? )?(?:year|month|week|day|hour|while|jahr|monat|woche|tag|stunde|weile|año|mes|semana|día|hora|rato|an|mois|semaine|jour|heure|anno|mese|settimana|giorno|ora)$/iu;
const CLOCK = /^(?:[01]?\d|2[0-3])[ .:h][0-5]\d$/;
const OF_A_DAY =
  /(?<!\p{L})(?:(?:at|for|what|which) time|um wie viel uhr|a qué hora|à quelle heure|a che ora|today|tomorrow|tonight|morning|afternoon|evening|wake|goes off|(?:mon|tues|wednes|thurs|fri|satur|sun)day|heute|morgen|weck\p{L}*|klingelt|(?:mon|diens|donners|frei|sams|sonn)tag|mittwoch|hoy|mañana|despiérta\p{L}*|suena|lunes|martes|miércoles|jueves|viernes|sábado|domingo|demain|réveill\p{L}*|domani|svegli\p{L}*)(?!\p{L})/iu;
/** "Set the alarm to 5 45", "pon la alarma a las 7 15" */
const SETS_A_CLOCK =
  /(?<!\p{L})(?:set|put|move|change|pon|ponme|stell\p{L}*|mets|mett\p{L}*|imposta)\s(?:\p{L}+\s){0,3}(?:alarms?|alarma|wecker|réveil|sveglia)(?!\p{L})/iu;
const ORDINAL = /^(?:\d{1,2}(?:st|nd|rd|th)|\d{1,2}\.)$/i;
const NAMES_A_CODE = /(?<!\p{L})(?:code|pin|combo|combination|kombination|código|clave|codice)(?!\p{L})/iu;

/** The names of the months as seven languages have them, whole and in short. */
const MONTHS = [
  ...new Set(
    ['en', 'de', 'es', 'fr', 'it', 'pt', 'nl'].flatMap((language) =>
      (['long', 'short'] as const).flatMap((month) => {
        const name = new Intl.DateTimeFormat(language, { month, timeZone: 'UTC' });
        return Array.from({ length: 12 }, (_, i) => name.format(Date.UTC(2026, i, 15)).replace(/\.$/, ''));
      }),
    ),
  ),
].join('|');
/** "June 2032", "12. Mai 2019", "junio de 2032", "01-10-2026", "2026-10-01": a day, or a month with its year. */
const DATES = new RegExp(
  [
    String.raw`(?<![\p{L}\d])(?:\d{1,2}(?:st|nd|rd|th|\.|er)? +(?:de |of )?)?(?:${MONTHS})\.?(?:,| de)? +(?:\d{1,2}(?:st|nd|rd|th)?,? +)?(?:19|20)\d\d(?!\d)`,
    String.raw`(?<![\d./-])(?:0?[1-9]|[12]\d|3[01])([./-])(?:0?[1-9]|[12]\d|3[01])\1(?:19|20)\d\d(?![\d/-])`,
    String.raw`(?<![\d./-])(?:19|20)\d\d-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])(?![\d/-])`,
  ].join('|'),
  'giu',
);
/** "The password is", "PIN:", "code", right before it: whatever stands there is meant as the secret. */
const CALLED_ONE =
  /(?<!\p{L})(?:pass(?:word|wort|code|phrase)|kennwort|contraseña|mot de passe|answer|antwort|respuesta|réponse|risposta|secret|key|login|codes?|pin|combo|combination|kombination|código|clave|codice)(?:[^.,;!?\n]{0,60}(?:\s(?:is|ist|es|est|è|lautet)|[:=]))?\s*["'“„]?$/iu;

/** Whether this is a date of the message, or a part of one: "2032" of "expires June 2032", "until March 2027". */
export const isInDate = (text: string, { start, end }: { start: number; end: number }): boolean =>
  [...text.matchAll(DATES)].some((m) => {
    const [from, to] = [m.index, m.index + m[0].length];
    // As a whole message it answers something, and nobody here knows what.
    if (end > to || end <= from || m[0] === text.trim()) return false;
    const lead = text.slice(start, from);
    return /^(?:\p{L}+[ :]+){0,3}$/u.test(lead) && !CALLED_ONE.test(text.slice(0, from));
  });

/** "1983-04-25" */
export const isDay = (value: string): boolean =>
  /^(?:19|20)\d\d-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/.test(value);
/** "The codes for the seasons 2024-2025": a year and the next one, unless it stands right behind the word for a code. */
export function isSeason(value: string, lead: string): boolean {
  const [, first, next] = /^((?:19|20)\d\d) ?[-–/] ?((?:\d\d)?\d\d)$/.exec(value) ?? [];
  if (first === undefined || next === undefined) return false;
  if (!String(Number(first) + 1).endsWith(next)) return false;
  return !/(?:codes?|pins?|combo|combination|kombination|código|clave|codice)(?:\s+(?:is|ist|es|est|è))?\s*[:=]?\s*$/iu.test(
    lead,
  );
}
/** `value` says when or how long, in the words of `said`. */
export const isMoment = (value: string, said: string): boolean =>
  (LEADS.test(value) && !hasDigit(value)) ||
  WHILE.test(value) ||
  ORDINAL.test(value) ||
  (CLOCK.test(value) && (OF_A_DAY.test(said) || SETS_A_CLOCK.test(said)) && !NAMES_A_CODE.test(said));
/** "Alarm for tomorrow": a clock, and what comes next is a time. */
export const isOfAClock = (text: string): boolean =>
  /(?<!\p{L})(?:alarms?|alarma|wecker|réveil|sveglia)(?!\p{L})/iu.test(text) &&
  OF_A_DAY.test(text) &&
  !NAMES_A_CODE.test(text);
