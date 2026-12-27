import { monthsIn } from '../dates.ts';
import { type Predicate, besideAmounts, secondOf } from '../predicates.ts';
import { UNSPACED, plain } from '../tombstones.ts';
import { saysLittle } from './phrases.ts';

const DAYS = `(?:mon|tues|wednes|thurs|fri|satur|sun)day|(?:montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonnabend|sonntag)|lunes|martes|miércoles|jueves|viernes|sábado|domingo|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche|lunedì|martedì|mercoledì|giovedì|venerdì|sabato|domenica`;
const HOURS = `mornings?|noon|midday|afternoons?|evenings?|nights?|bedtime|breakfast|lunch|dinner|morgens?|früh|mittags?|nachmittags?|abends?|nachts?|nacht|frühstück|mittagessen|abendessen|mañanas?|mediodía|tardes?|noches?|desayuno|cena|matin|midi|soir|nuit|petit-déjeuner|mattina|pomeriggio|sera|notte|colazione|pranzo`;
const TIMES = new RegExp(
  `(?<!\\p{L})(?:${DAYS}|weekends?|weekdays?|wochenenden?|wochentags|werktags|fin(?:es)? de semana|week-ends?|fine settimana|${HOURS})s?(?!\\p{L})`,
  'iu',
);
/** "This morning" and "yesterday evening" are when it changed. */
const ONCE =
  /(?<!\p{L})(?:this|yesterday|last|tomorrow|heute|gestern|diesen|letzten|esta|ayer|ce|hier|questa|ieri) (?:\p{L}+)/giu;
const ON_THAT_DAY = /(?<!\p{L})(?:on|since|am|seit) \p{L}+(?:day|tag|woch)(?!\p{L})/giu;
/** Whether words hold for some hours or days only. */
export const isAtTimes = (text: string): boolean => TIMES.test(text.replace(ONCE, ' '));
/** The same of an end: "on Friday" is its day, and "on Fridays" a part. */
export const endsAtTimes = (text: string): boolean => isAtTimes(text.replace(ON_THAT_DAY, ' '));
const isDay = new RegExp(`^(?:${DAYS})$`, 'iu');

/** Words that name nothing: how much, how often, and what one does with it. */
const TALK = new Set(
  `take takes taking took get gets got have has had owe owes owed pay pays paid earn put puts went goes going down only
  still amount daily day days week weeks month months year every each per once twice today there then than its her his
  their our total bank account accounts instead after before right just the for and with was are raised lowered
  increased reduced changed way finally currently ich mein meine meinen meinem nehme habe schulde schuldet mir dir ihm ihr für den die der dem
  jetzt nur noch auf wurde ist sind bin erhöht gesenkt reduziert geändert beträgt nun mittlerweile inzwischen tomo debo
  ahora prends dois maintenant prendo devo adesso`.split(/\s+/),
);
/** When a medicine is taken. "For lunch" says what a debt is for. */
const WHEN = new Set(
  `dose doses doctor morning mornings evening evenings night nights noon midday breakfast lunch dinner bedtime morgens
  abends mittags nachts`.split(/\s+/),
);
export function wordsIn(text: string, kind: Predicate | undefined): string[] {
  const known = new Set([kind?.slug ?? '', ...(kind?.words ?? [])].flatMap((w) => plain(w).split(/[ _-]/)));
  return (plain(besideAmounts(text)).match(/[\p{L}\p{N}]+/gu) ?? []).filter(
    (w) =>
      (w.length > 2 || UNSPACED.test(w)) &&
      !/^\d+$/.test(w) &&
      !saysLittle(w) &&
      !TALK.has(w) &&
      !(kind?.sensitive === 'health' && WHEN.has(w)) &&
      !known.has(w) &&
      !known.has(w.replace(/s$/, '')),
  );
}
/** The words that tell a thing from others of its kind: its name in the key and in the value. */
export const namesOf = (key: string, value: string, kind: Predicate | undefined): string[] => [
  ...new Set([value, secondOf(key).replaceAll('_', ' ')].flatMap((w) => wordsIn(w, kind))),
];

/** What people say around a thing that is over, which names nothing. */
const AROUND = new Set(
  `longer more anymore any already true done did stopped stop ended over gone gave given give sent returned have been
  since ago week last even square quits again finally money cash back everything everybody nothing anything off settled
  cancelled canceled abgesagt storniert repaid refunded yesterday thing whole full sum owes even she him you your and from into geld alles
  nichts mehr quitt wir hat haben sein ihre ihren seine wieder zurück zurückgegeben zurückgezahlt zurückbezahlt
  zurückbekommen beglichen erledigt bezahlt gestern heute endlich mein meine meinen dass mich uns kein keine nicht nehme
  working works work job good arbeitet arbeite thats its dont doesnt ive theyre hes shes theres bei beim`.split(
    /\s+/,
  ),
);
/** The words of the owner about an end that name something, without its day or month. */
export const namesIn = (text: string): string[] =>
  wordsIn(text, undefined).filter((w) => !AROUND.has(w) && !isDay.test(w) && monthsIn(`in ${w}`).size === 0);
const FORMS = ['', 's', 'es', 'ed', 'ing'];
export const isIn = (names: readonly string[], w: string): boolean =>
  names.some((n) => FORMS.some((f) => n + f === w || w + f === n));
