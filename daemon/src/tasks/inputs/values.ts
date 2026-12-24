import { type Day, withIsoDays } from '../../memory/dates.ts';
import type { TaskInput } from '../schema/types.ts';
import { amountIn } from '../teach/checks.ts';
import { airportIn } from './airports.ts';

const MONTH =
  '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const TO = String.raw`\s*(?:-|–|—|to|till|until|through|and)\s*(?:the )?`;
const NTH = String.raw`(\d{1,2})(?:st|nd|rd|th)?`;
/** "12 to 19 March" and "March 12 to 19": the month is said once and meant twice. */
const spelt = (words: string): string =>
  words
    .replace(
      new RegExp(`(?<![\\p{L}\\p{N}])${NTH}${TO}${NTH}(?: of)? (${MONTH})(?!\\p{L})`, 'giu'),
      '$1 $3 to $2 $3',
    )
    .replace(new RegExp(`(?<!\\p{L})(${MONTH}) ${NTH}${TO}${NTH}(?![\\p{N}:.])`, 'giu'), '$1 $2 to $1 $3');
const plus = (day: Day, days: number): Day => Temporal.PlainDate.from(day).add({ days }).toString();
const COUNT = new Map(
  'one two three four five six seven eight nine ten'.split(' ').map((w, i): [string, number] => [w, i + 1]),
);
const daysOf = (words: string, today: Day): Day[] =>
  [...withIsoDays(spelt(words), today).matchAll(/(?<![\d-])(\d{4}-\d{2}-\d{2})(?![\d-])/g)].flatMap(
    (m) => m[1] ?? [],
  );

function spanIn(words: string, today: Day): string | null {
  const low = words.toLowerCase();
  const weekend = /(?<!\p{L})(this|next|the) weekend(?!\p{L})/u.exec(low);
  if (weekend !== null) {
    const now = Temporal.PlainDate.from(today).dayOfWeek;
    const saturday = plus(today, ((6 - now + 7) % 7) + (weekend[1] === 'next' && now < 6 ? 7 : 0));
    return `${saturday} to ${plus(saturday, 1)}`;
  }
  const [from, second] = daysOf(words, today);
  if (from === undefined) return null;
  const to =
    second !== undefined && second < from
      ? Temporal.PlainDate.from(second).add({ years: 1 }).toString()
      : second;
  if (to !== undefined) return `${from} to ${to}`;
  const long = /(?<!\p{L})for (?:a|an|(\d{1,2}|\p{L}+)) (night|day|week)s?(?!\p{L})/u.exec(low);
  if (long === null) return from;
  const n = long[1] === undefined ? 1 : (COUNT.get(long[1]) ?? Number(long[1]));
  return Number.isInteger(n)
    ? `${from} to ${plus(from, long[2] === 'week' ? 7 * n : long[2] === 'day' ? n - 1 : n)}`
    : from;
}

const NO_PLACE = new RegExp(
  `^(?:${MONTH}|monday|tuesday|wednesday|thursday|friday|saturday|sunday|i|me|my|the|a|an|it|you|this|that|next|today|tomorrow|please|find|check|look|compare|book|show|give|what|when|where|how|can|could|and|or|for|business|economy|first)$`,
  'iu',
);
const NAME = String.raw`\p{Lu}[\p{L}'’.-]*(?: (?:de|la|del|di|da|van|den|of|the) \p{Lu}[\p{L}'’-]*| \p{Lu}[\p{L}'’-]*)*`;
const plainName = (s: string | undefined): string | null => {
  const kept = (s ?? '')
    .split(' ')
    .filter((w, i, all) => !(NO_PLACE.test(w) && (i === 0 || i === all.length - 1)));
  const name = kept.join(' ').replace(/[.'’]+$/u, '');
  return name === '' ? null : name;
};
/** The place in some words. `side`: where one goes or where one comes from, when a task asks for both. */
function placeIn(words: string, side: 'from' | 'to' | null): string | null {
  const before =
    side === 'from' ? 'from' : side === 'to' ? 'to|in|for|near|around|at' : 'to|in|near|around|at|for';
  for (const m of words.matchAll(new RegExp(`(?<!\\p{L})(?:${before}) (${NAME})`, 'gu'))) {
    const name = plainName(m[1]);
    if (name !== null) return name;
  }
  if (side === 'from') return null;
  // "trip to lisbon", as it is typed on a phone.
  const small =
    /(?<!\p{L})(?:trip|travel\p{L}*|flights?|fly\p{L}*|go(?:ing)?|weekend|hotels?|holiday|week|drive|train) (?:to|in) (\p{Ll}{3,}(?: city)?)/u.exec(
      words,
    )?.[1];
  if (small !== undefined && !NO_PLACE.test(small)) return small;
  // "Lisbon, 12 to 19 March."
  const first = new RegExp(
    `^\\s*(${NAME})(?=\\s*(?:[,.;:]|$| from | \\d))`,
    'u',
  ).exec(words)?.[1];
  return plainName(first);
}

const sideOf = (name: string): 'from' | 'to' | null =>
  /(?<!\p{L})(?:from|origin|start|home|departure|leaving)(?!\p{L})/iu.test(name)
    ? 'from'
    : /(?<!\p{L})(?:to|destination|goal|arrival|where)(?!\p{L})/iu.test(name)
      ? 'to'
      : null;

/** What some words of the owner give for one input, read by code alone (rule 24 of the lane). Null: nothing sure. */
export function valueIn(
  input: Pick<TaskInput, 'name' | 'type' | 'choices'>,
  words: string,
  today: Day,
): string | null {
  switch (input.type) {
    case 'days':
      return spanIn(words, today);
    case 'date':
      return daysOf(words, today)[0] ?? null;
    case 'money': {
      const found = amountIn(words);
      return found === null ? null : [found.value, found.currency].filter(Boolean).join(' ');
    }
    case 'number': {
      const rest = withIsoDays(spelt(words), today).replace(/\d{4}-\d{2}-\d{2}/g, ' ');
      if (amountIn(rest) !== null) return null;
      const said = /(?<![\p{L}\p{N}.,:])(\d+(?:\.\d+)?)(?![\p{L}\p{N}:])/u.exec(rest)?.[1];
      const word = /(?<!\p{L})(one|two|three|four|five|six|seven|eight|nine|ten)(?!\p{L})/iu.exec(rest)?.[1];
      return said ?? (word === undefined ? null : String(COUNT.get(word.toLowerCase())));
    }
    case 'choice':
      return (
        (input.choices ?? [])
          .toSorted((a, b) => b.length - a.length)
          .find((c) => words.toLowerCase().includes(c.toLowerCase())) ?? null
      );
    case 'airport': {
      const place = placeIn(words, sideOf(input.name));
      return (
        (place === null ? null : airportIn(place)) ?? (sideOf(input.name) === null ? airportIn(words) : null)
      );
    }
    case 'place':
      return placeIn(words, sideOf(input.name));
    case 'person':
      return plainName(
        new RegExp(`(?<!\\p{L})(?:with|for|to|about|from|meet(?:ing)?|call) (${NAME})`, 'u').exec(words)?.[1],
      );
    case 'text':
      return /["“„]([^"”“]{2,300})["”“]/u.exec(words)?.[1] ?? null;
  }
}
