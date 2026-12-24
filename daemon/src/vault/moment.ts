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
  /(?<!\p{L})(?:today|tomorrow|tonight|morning|afternoon|evening|wake|goes off|(?:mon|tues|wednes|thurs|fri|satur|sun)day|heute|morgen|weck\p{L}*|klingelt|(?:mon|diens|donners|frei|sams|sonn)tag|mittwoch|hoy|mañana|despiérta\p{L}*|suena|lunes|martes|miércoles|jueves|viernes|sábado|domingo|demain|réveill\p{L}*|domani|svegli\p{L}*)(?!\p{L})/iu;
const NAMES_A_CODE = /(?<!\p{L})(?:code|pin|combo|combination|kombination|código|clave|codice)(?!\p{L})/iu;

/** `value` says when or how long, in the words of `said`. */
export const isMoment = (value: string, said: string): boolean =>
  (LEADS.test(value) && !hasDigit(value)) ||
  WHILE.test(value) ||
  (CLOCK.test(value) && OF_A_DAY.test(said) && !NAMES_A_CODE.test(said));
/** "Alarm for tomorrow": a clock, and what comes next is a time. */
export const isOfAClock = (text: string): boolean =>
  /(?<!\p{L})(?:alarms?|alarma|wecker|réveil|sveglia)(?!\p{L})/iu.test(text) &&
  OF_A_DAY.test(text) &&
  !NAMES_A_CODE.test(text);
