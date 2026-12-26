import { spokenPlainly } from '../route/spoken.ts';
import { LANGUAGE, LASTS, SPEAK, TO_ALL } from '../route/sure.ts';

/** What a rule is of when there can be only one: the language, how long an answer is, how the owner is spoken to. */
interface Matter {
  of: 'language' | 'length' | 'form' | 'name';
  is: string;
  /** "Never answer in German": it says what not, and leaves the rest. */
  isNot?: true;
}

const LASTING = `(?:(?:${LASTS}|please|now)[ ,]+)*`;
const TAIL = `(?:[ ,]+(?:${LASTS}|please|again|now|instead))*`;
const whole = (form: string): RegExp =>
  new RegExp(`^${LASTING}(never |don't ever |do not ever |don't |do not )?${form}${TAIL}$`, 'u');
const YOURS = '(?:all )?(?:your|the) (?:answers|replies|messages|responses)';
const FORMS: readonly [Matter['of'], RegExp][] = [
  ['language', whole(`(?:${SPEAK}(?: in)?|use|switch to) (${LANGUAGE})(?: (?:to|with) me)?`)],
  [
    'length',
    whole(
      `${SPEAK} (?:in )?(briefly|shortly|short|brief|long|short sentences|one sentence|two sentences|three sentences|at length|in detail|great detail|more detail|detail)`,
    ),
  ],
  ['length', whole(`keep ${YOURS} (?:very |more )?(short|brief|concise|long|detailed)`)],
  [
    'length',
    whole(
      `(?:be|give me) (?:very |more )?(brief|concise|short answers|long answers|detailed|detailed answers)(?: (?:with|to) me)?`,
    ),
  ],
  [
    'form',
    whole(
      `(?:be|stay|${SPEAK}|address me) (?:very |more )?(formal|formally|informal|informally)(?: (?:with|to) me)?`,
    ),
  ],
  ['name', whole("(?:call|address) me(?: as)? ([\\p{L}'-]+(?: [\\p{L}'-]+){0,2})")],
];

/** Null where the words hold anything more: a condition, a place, a person. Such a rule stands beside the others. */
function matterOf(words: string): Matter | null {
  const said = spokenPlainly(words).replace(TO_ALL, '');
  for (const [of, form] of FORMS) {
    const m = form.exec(said);
    if (m?.[2] === undefined) continue;
    return { of, is: m[2], ...(m[1] === undefined ? {} : { isNot: true as const }) };
  }
  return null;
}
/** Whether the newer rule leaves no room for the older one: "answer in English" for "answer in German". */
export function takesThePlaceOf(newer: string, older: string): boolean {
  const [a, b] = [matterOf(newer), matterOf(older)];
  if (a === null || b === null || a.of !== b.of) return false;
  if (a.isNot === true && b.isNot === true) return false;
  // "Never answer in German" ends "answer in German", and says nothing against "answer in English".
  return a.isNot === true || b.isNot === true ? a.is === b.is : a.is !== b.is;
}
