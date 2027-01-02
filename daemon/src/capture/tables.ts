/** Words that say nothing of what happened. A sentence may hold them beside what a pattern names. */
export const LITTLE: ReadonlySet<string> = new Set(
  `i i've we we've have had just also only so ok okay hey again the a an my our of for it's its was were is
  ich hab habe habs hatte wir haben bin war waren gerade eben auch nur also wieder noch ein eine einen einem der die das
  den dem mein meine meinen für von`.split(/\s+/),
);
/** A part of a sentence that holds one of these is no name of a thing. */
export const NO_NAME: ReadonlySet<string> = new Set(
  `and or but if then not no never nobody nothing without unless until because instead except when while before after
  that which who whom whose this these those there here you your he she they them him her us me
  will would should shall could can may might must want wants wanted need needs let lets please remind tell ask show
  tomorrow next later soon maybe perhaps almost nearly roughly around approximately
  und oder aber wenn falls nicht kein keine keinen nie niemand nichts ohne bis weil statt außer bevor nachdem dass
  du dir dich dein sie er ihr ihm uns mir werde wird würde soll sollte kann könnte darf muss will möchte bitte erinner
  erinnere zeig zeige morgen später bald vielleicht fast beinahe ungefähr etwa circa`.split(/\s+/),
);

/**
 * Beside an amount these can turn round who paid whom: "was paid", "paid by Anna", "bezahlt bekommen". Outside of the words
 * that a pattern names itself, one of them is enough for no row.
 */
export const TURNS: ReadonlySet<string> = new Set(
  `by from back be been being are get gets got getting give gives gave given receive received refund refunded
  reimbursed owe owes owed von vom durch zurück bekommen bekam bekomme gekriegt kriege kriegte erhalten erhielt
  wurde wurden worden werden erstattet geschuldet`.split(/\s+/),
);
/** The same right before the word of what was done, where something else than the owner is the one who did it. */
export const COPULA: ReadonlySet<string> = new Set(`was were is it it's its bin war waren`.split(/\s+/));
/** Behind the word of what was done a name comes after one of these: "bezahlt hat Anna", unless it is the owner. */
export const HELPS: ReadonlySet<string> = new Set(
  `had have hab habe habs haben hatte hat hatten has`.split(/\s+/),
);
export const OWNER: ReadonlySet<string> = new Set(`i we ich wir`.split(/\s+/));

/** With one of these at its beginning a sentence asks, with a question mark or without. */
export const ASKS =
  /^\W*(?:how|what|what's|whats|when|where|who|which|why|did|do|does|am|are|can|could|would|should|shall|will|may|was|were|is|has|have (?:i|we|you)|had (?:i|we|you)|show|list|give|tell|find|count|wie|was|wann|wo|wer|welche[rsnm]?|warum|kann|könnte|soll|sollte|darf|hab(?:e)? ich|zeig(?:e)?|liste)(?![\p{L}'’])/iu;
/** Words of asking anywhere in it. */
export const ASKING =
  /(?<![\p{L}])(?:how (?:many|much|often|far|long)|what (?:was|is|were|are|did)|show me|when did|wie (?:viele?|oft|weit|lange)|was (?:war|ist)|zeig mir)(?![\p{L}])/iu;

type Unit = readonly [kind: string, times: readonly [bigint, number], names: string];
/**
 * What is measured, how often the smallest of its kind it is, as digits and a power of ten, and what people call it.
 * Only what is an exact part of the other stands under one kind: a mile is no number of kilometres.
 */
const UNITS: readonly Unit[] = [
  ['length', [1n, 0], 'm meter meters metre metres'],
  ['length', [1n, 3], 'km k kms kilometer kilometers kilometre kilometres kilometern'],
  ['length', [1n, -2], 'cm centimeter centimeters centimetre centimetres zentimeter'],
  ['mile', [1n, 0], 'mi mile miles meile meilen'],
  ['foot', [1n, 0], 'ft foot feet'],
  ['time', [1n, 0], 'sec s secs second seconds sekunde sekunden'],
  ['time', [60n, 0], 'min mins minute minutes minuten'],
  ['time', [3600n, 0], 'h hr hrs hour hours std stunde stunden'],
  ['mass', [1n, 0], 'g gram grams gramme gramm'],
  ['mass', [1n, 3], 'kg kgs kilo kilos kilogram kilograms kilogramm'],
  ['mass', [1n, -3], 'mg milligram milligrams milligramm'],
  ['pound', [1n, 0], 'lb lbs pound pounds'],
  ['stone', [1n, 0], 'st stone stones'],
  ['volume', [1n, 0], 'l liter liters litre litres litern'],
  ['volume', [1n, -3], 'ml milliliter milliliters millilitre millilitres'],
  ['volume', [1n, -2], 'cl'],
  ['volume', [1n, -1], 'dl'],
  ['energy', [1n, 0], 'kcal cal cals calorie calories kalorie kalorien'],
  ['power', [1n, 0], 'kwh kilowatthour kilowatthours kilowattstunden'],
  ['heat', [1n, 0], '° °c c degree degrees celsius grad'],
  ['share', [1n, 0], '% percent prozent'],
  ['pulse', [1n, 0], 'bpm'],
  ['sugar', [1n, 0], 'mmol'],
  ['time_of_days', [1n, 0], 'd day days tag tage tagen'],
  ['night', [1n, 0], 'night nights nacht nächte'],
  ['step', [1n, 0], 'step steps schritt schritte'],
  ['repeat', [1n, 0], 'rep reps repetition repetitions wiederholung wiederholungen'],
  ['set', [1n, 0], 'set sets satz sätze'],
  ['glass', [1n, 0], 'glass glasses glas gläser'],
  ['cup', [1n, 0], 'cup cups tasse tassen'],
  ['page', [1n, 0], 'page pages seite seiten'],
];
const BY_NAME = new Map(
  UNITS.flatMap(([kind, times, names]) => names.split(' ').map((n) => [n, { kind, times }] as const)),
);
export interface Measure {
  kind: string;
  times: readonly [digits: bigint, power: number];
}
/** What a word measures. A word that no list knows counts things of that name: "3 laps". */
export function measureOf(word: string): Measure {
  const w = word.toLowerCase();
  const known = BY_NAME.get(w);
  if (known !== undefined) return known;
  const one = /(?:ss|x|z|ch|sh)es$/.test(w) ? w.slice(0, -2) : /[^s]s$/.test(w) ? w.slice(0, -1) : w;
  return { kind: `:${one}`, times: [1n, 0] };
}
export const isKnownUnit = (word: string): boolean => BY_NAME.has(word.toLowerCase());

const ONES: Readonly<Record<string, number>> = {
  ...{ one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9 },
  ...{ eins: 1, zwei: 2, drei: 3, vier: 4, fünf: 5, sechs: 6, sieben: 7, acht: 8, neun: 9 },
};
const TEENS: Readonly<Record<string, number>> = {
  ...{ ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16 },
  ...{ seventeen: 17, eighteen: 18, nineteen: 19, zehn: 10, elf: 11, zwölf: 12, dreizehn: 13 },
  ...{ vierzehn: 14, fünfzehn: 15, sechzehn: 16, siebzehn: 17, achtzehn: 18, neunzehn: 19 },
};
const TENS: Readonly<Record<string, number>> = {
  ...{ twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 },
  ...{ zwanzig: 20, dreißig: 30, dreissig: 30, vierzig: 40, fünfzig: 50, sechzig: 60, siebzig: 70 },
  ...{ achtzig: 80, neunzig: 90 },
};
/** Every number under a hundred that is one word: `five`, `twenty-five`, `fünfundzwanzig`. */
export const SMALL: ReadonlyMap<string, number> = new Map([
  ...Object.entries({ ...ONES, ...TEENS, ...TENS }),
  ...Object.entries(TENS).flatMap(([t, tens]) =>
    Object.entries(ONES).flatMap(([o, ones]): [string, number][] => [
      [`${t}-${o}`, tens + ones],
      [`${o === 'eins' ? 'ein' : o}und${t}`, tens + ones],
    ]),
  ),
]);
/** Words for many, and the zeros that each stands for. */
export const MANY: Readonly<Record<string, number>> = {
  ...{ hundred: 2, hundert: 2, thousand: 3, tausend: 3, tsd: 3, million: 6, millions: 6, millionen: 6 },
  ...{ mio: 6 },
};
