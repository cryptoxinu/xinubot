import type { Day } from '../../memory/dates.ts';
import { valueIn } from '../inputs/values.ts';
import { type Part, WAYS, type Way, isOtherField, spelt } from '../lookup/planned.ts';
import type { InputType, TaskInput } from '../schema/types.ts';
import type { ShownField } from './shown.ts';

/** Which part of which input goes into a field. `isSure`: code knows how the site wants it written. */
export interface Use {
  input: string;
  part?: Part;
  as?: Way;
  isSure: boolean;
}
export interface FromExamples {
  inputs: TaskInput[];
  uses: ReadonlyMap<ShownField, Use>;
  /** Fields for words to somebody or for somebody's details. No task asks for these. */
  left: ShownField[];
}

interface Dated {
  day: Day;
  as: Way;
}
const dayOf = (year: string, month: string, day: string): Day[] => {
  try {
    return [Temporal.PlainDate.from(`${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`).toString()];
  } catch {
    // There is no 13th month, so it was the other way round.
    return [];
  }
};
/** Each day that an example can mean, with the way in which it is written. */
function daysIn(value: string, today: Day): Dated[] {
  const [, a = '', b = '', year = ''] = /^(\d{1,2})[/.](\d{1,2})[/.](\d{4})$/.exec(value) ?? [];
  const read = valueIn({ name: 'date', type: 'date' }, value, today);
  const days = new Set([...(read === null ? [] : [read]), ...dayOf(year, b, a), ...dayOf(year, a, b)]);
  return [...days].flatMap((day) =>
    WAYS.flatMap((as) => (spelt(day, undefined, as) === value ? [{ day, as }] : [])),
  );
}

/** Our own names for what a field asks for. What the page calls it goes into no text that a bot reads. */
const NAMES: readonly [RegExp, string, InputType?][] = [
  [/(?<!\p{L})(?:adults?|guests?|passengers?|travell?ers?|people|persons?)(?!\p{L})/iu, 'people', 'number'],
  [/(?<!\p{L})rooms?(?!\p{L})/iu, 'rooms', 'number'],
  [/(?<!\p{L})(?:nights?|days?)(?!\p{L})/iu, 'nights', 'number'],
  [/(?<!\p{L})(?:from|origin|departure|leaving)(?!\p{L})/iu, 'from', 'place'],
  [/(?<!\p{L})(?:to|destination|arrival|going)(?!\p{L})/iu, 'to', 'place'],
  [/(?<!\p{L})(?:where|place|city|town|location|pick-?up)(?!\p{L})/iu, 'place', 'place'],
];
const FIGURE = /^\d+(?:[.,]\d+)?$/;
function plainInput({ at, value }: ShownField): { name: string; type: InputType } {
  const isFigure = FIGURE.test(value);
  const known = NAMES.find(([form, , type]) => form.test(at.name) && (type === 'number') === isFigure);
  if (known !== undefined) {
    const [, name, type = 'text'] = known;
    return { name, type: type === 'place' && /^[A-Z]{3}$/.test(value) ? 'airport' : type };
  }
  return isFigure ? { name: 'number', type: 'number' } : { name: 'search words', type: 'text' };
}

const nameOf = ({ at }: ShownField): string => JSON.stringify([at.role, at.name]);
const isPlace = ({ type }: { type: InputType }): boolean => type === 'place' || type === 'airport';

/** What the owner typed as examples becomes what they are asked for each time (rule 101). No example goes along. */
export function inputsOf(fields: readonly ShownField[], today: Day): FromExamples {
  const left = fields.filter((f) => isOtherField(f.at.name));
  // A field that they filled in twice is one thing to ask for, and the last example says best what it takes.
  const byName = new Map(fields.filter((f) => !left.includes(f)).map((f) => [nameOf(f), f]));
  const own = [...byName.values()];
  const read = new Map(own.map((f) => [f, daysIn(f.value, today)]));
  const dated = own.filter((f) => (read.get(f) ?? []).length > 0);
  // "03/04/2027" can be read two ways, and "28/04/2027" beside it only one: a site writes all its days alike.
  const ways = WAYS.filter((way) => dated.every((f) => read.get(f)?.some((d) => d.as === way)));
  const [way] = ways;
  const how = { isSure: ways.length === 1, ...(way === undefined || way === 'iso' ? {} : { as: way }) };

  const inputs: TaskInput[] = [];
  const uses = new Map<ShownField, Use>();
  const add = (name: string, type: InputType): string => {
    let free = name;
    for (let n = 2; inputs.some((i) => i.name === free); n++) free = `${name} ${n}`;
    inputs.push({ name: free, type, required: true });
    return free;
  };
  const plain = new Map(own.filter((f) => !dated.includes(f)).map((f) => [f, plainInput(f)]));
  const isOnlyPlace = [...plain.values()].filter(isPlace).length === 1;
  const span = dated.length === 2 ? dated : null;
  for (const f of own) {
    if (span?.[1] === f) {
      const input = uses.get(span[0] ?? f)?.input ?? add('dates', 'days');
      uses.set(f, { input, part: 'to', ...how });
    } else if (span?.[0] === f) uses.set(f, { input: add('dates', 'days'), part: 'from', ...how });
    else if (dated.includes(f)) uses.set(f, { input: add('date', 'date'), ...how });
    else {
      const what = plain.get(f) ?? plainInput(f);
      const name = isPlace(what) && isOnlyPlace ? 'place' : what.name;
      uses.set(f, { input: add(name, what.type), isSure: true });
    }
  }
  for (const f of fields) {
    const use = uses.get(byName.get(nameOf(f)) ?? f);
    if (use !== undefined) uses.set(f, use);
  }
  return { inputs, uses, left };
}
