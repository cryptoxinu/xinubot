import type { Block, Json, ListRow, Rule, TableBlock, Value, View, Worked } from '@xinu/proto';
import {
  type Amount,
  CURRENCIES,
  NUMBER,
  amountOf,
  canonical,
  dayText,
  digits,
  momentOf,
  sayNumber,
  tidy,
} from './numbers.ts';
import { failed, workOut } from './derive.ts';
import type { Report } from './report.ts';
import { type Sum, between, moneySums } from './sums.ts';
import { type Row, blockRows, fold, isEmpty, isWorked, same, stateOf, textOf } from './rows.ts';

/**
 * Where a view says the same thing twice, both must agree (R-405, R-406). What code can count is counted from the rows;
 * a number typed beside them is mended where it is off by a rounding, and is a fault where it says something else.
 */

/** Something of the view that code has counted. */
interface Countable {
  n: number;
  unit: string;
  /** What is counted, in the singular: "headache". */
  nouns: string[];
  /** The words after the number, where the bot named them: "headaches this month". */
  phrase: string;
  /** All rows of a block, so that no text can speak of more. */
  whole: boolean;
}

const stem = (word: string): string => {
  const w = fold(word);
  if (/ies$/.test(w) && w.length > 4) return `${w.slice(0, -3)}y`;
  if (/(ss|x|ch|sh)es$/.test(w)) return w.slice(0, -2);
  return /[^s]s$/.test(w) && w.length > 3 ? w.slice(0, -1) : w;
};
const wordsOf = (text: string): string[] => fold(text).match(/[\p{L}\p{M}'’-]+/gu) ?? [];
const EMPTY_WORDS = new Set([
  'the',
  'a',
  'an',
  'my',
  'your',
  'our',
  'all',
  'of',
  'in',
  'to',
  'and',
  'by',
  'one',
  'ones',
]);
/** The last word that names a thing: "Open tasks" is of tasks, "The five" of nothing. */
const nounOf = (title: string | undefined): string[] => {
  const last = wordsOf(title ?? '').at(-1);
  return last === undefined || EMPTY_WORDS.has(last) || last in SMALL ? [] : [stem(last)];
};

const SMALL: Record<string, number> = {
  ...{
    two: 2,
    three: 3,
    four: 4,
    five: 5,
    six: 6,
    seven: 7,
    eight: 8,
    nine: 9,
    ten: 10,
    eleven: 11,
    twelve: 12,
  },
};

const ownTitle = (b: Block): string | undefined =>
  'title' in b ? b.title : 'label' in b ? b.label : undefined;
const COUNTED = ['list', 'table', 'timeline'];

function countables(view: View): Countable[] {
  const state = stateOf(view);
  const out: Countable[] = [];
  const add = (n: number, unit: string, nouns: string[], phrase = '', whole = false): void => {
    out.push({ n, unit: canonical(unit), nouns, phrase: fold(phrase).trim(), whole });
  };
  for (const b of view.blocks) {
    if (COUNTED.includes(b.type)) {
      const rows = blockRows(view, b, state) ?? [];
      const first = b.type === 'table' ? nounOf(b.columns[0]?.title) : [];
      add(rows.length, '', [...nounOf(ownTitle(b)), ...first], '', true);
    }
    if (b.type === 'board') add(blockRows(view, b)?.length ?? 0, '', nounOf(b.title), '', true);
    if (b.type === 'drawing') add(b.shapes.filter((s) => s.kind === 'seat').length, '', ['seat'], '', true);
    if (b.type === 'media') add(b.pictures.length, '', ['photo', 'picture'], '', true);
    if (b.type === 'calendar') {
      const [from, to] = [momentOf(b.from)?.day, momentOf(b.to)?.day];
      if (typeof from === 'number' && typeof to === 'number')
        add(to - from, '', ['night'], '', b.kind !== 'month');
    }
    if (b.type === 'table')
      for (const [key, sum] of totals(b)) add(sum.n, sum.unit, [`sum ${key}`], '', true);
  }
  for (const { value, label } of workedIn(view)) {
    const { result, unit = '' } = value;
    if (typeof result !== 'number') continue;
    const counts = value.rule === 'count' || value.rule === 'nights' || value.rule === 'days';
    const nouns = [...wordsOf(unit).slice(0, 1).map(stem), ...nounOf(label)];
    if (value.rule === 'nights') nouns.push('night');
    add(
      result,
      counts ? '' : unit,
      counts ? nouns : [`${value.rule ?? ''} ${label ?? ''}`],
      counts ? unit : '',
    );
  }
  return out;
}

/** Every value of the view that code worked out, with the words beside it. */
export function workedIn(view: View): { value: Worked; label: string | undefined }[] {
  const of = (
    label: string | undefined,
    ...values: (Value | undefined)[]
  ): { value: Worked; label: string | undefined }[] =>
    values.filter(isWorked).map((value) => ({ value, label }));
  return [
    ...of(view.title, view.aside),
    ...view.blocks.flatMap((b) => {
      if (b.type === 'stat') {
        const value = isWorked(b.value) ? { ...b.value, unit: b.value.unit ?? b.unit ?? '' } : b.value;
        return [...of(b.unit ?? b.label, value), ...of(b.label, b.note, b.change, b.goal)];
      }
      const aside = 'aside' in b ? of(b.title, b.aside) : [];
      return b.type === 'list' ? [...aside, ...b.rows.flatMap((r) => of(r.title, r.end, r.endNote))] : aside;
    }),
  ];
}

/** The sum of each column that a table totals. */
function totals(t: TableBlock): [string, Amount][] {
  const keys = t.total ?? [];
  return keys.flatMap((key): [string, Amount][] => {
    const found = t.rows.flatMap((r) => amountOf(r.cells[key]) ?? []);
    const unit = t.columns.find((c) => c.key === key)?.unit ?? found.find((a) => a.unit !== '')?.unit ?? '';
    return found.length === 0 ? [] : [[key, { n: tidy(found.reduce((s, a) => s + a.n, 0)), unit }]];
  });
}

/** Every amount that a row or a field of the view holds, as "12.5 EUR". */
function given(view: View): Set<string> {
  const out = new Set<string>();
  const add = (v: Json | undefined, unit = ''): void => {
    const a = amountOf(v);
    if (a !== null) out.add(`${tidy(Math.abs(a.n))} ${canonical(a.unit === '' ? unit : a.unit)}`);
  };
  for (const b of view.blocks) {
    const unit = 'unit' in b ? (b.unit ?? '') : '';
    for (const row of blockRows(view, b) ?? []) {
      for (const [key, v] of Object.entries(row)) {
        const column = b.type === 'table' ? b.columns.find((c) => c.key === key)?.unit : undefined;
        add(v, column ?? unit);
      }
    }
    if (b.type === 'stat' && !isWorked(b.value)) add(b.value, unit);
    if (b.type === 'chart')
      for (const s of b.series) for (const v of s.values ?? []) if (v !== null) add(v, unit);
  }
  return out;
}

const AMOUNT = String.raw`(?<sign>[€$£¥]\s?)?(?<number>${NUMBER})(?<unit>\s?%|\s?[€$£¥](?!\d)|\s(?:${CURRENCIES}|euros?)\b)?`;
const TOKEN = new RegExp(
  String.raw`(?<![\p{L}\p{N}.,:/-])(?:${AMOUNT}(?![\p{N}:/]|[.,]\d)|(?<word>${Object.keys(SMALL).join('|')})(?![\p{L}\p{N}-]))`,
  'giu',
);

const ALL_BEFORE = /\b(all|all of the|all the|in all|in total|a total of|altogether|there (are|were))\s*$/i;
const ALL_AFTER = /^\s*(in all|in total|altogether|together|all told)\b/i;
const ENDS = /^\s*([.,;:!?)]|$)/;
const TOTAL_WORDS = new RegExp(
  [
    String.raw`\b(?:in all|in total|(?:the |grand )?total(?: of)?|altogether|all told|all together|together|overall|adds? up to|sum(?: of)?|comes? to)\b`,
    // "You have spent", and not "Kim paid": what one person gave is a row.
    String.raw`\b(?:you|we|i|you['’]ve|we['’]ve|i['’]ve)\b[^.!?]{0,20}\b(?:spent|paid)\b`,
    String.raw`(?<!\p{L})(?:summe|insgesamt|gesamt\p{L}*|zusammen|alles in allem)(?!\p{L})`,
    String.raw`(?<!\p{L})(?:du|ihr|wir|ich|sie|es)(?!\p{L}).{0,60}(?<!\p{L})(?:ausgegeben|bezahlt|gezahlt)(?!\p{L})`,
    String.raw`(?<!\p{L})(?:au total|en tout|en total|totale|totaal|in totaal|in tutto|somme)(?!\p{L})`,
  ].join('|'),
  'iu',
);
/** Words that make a total of more, or of less, than the rows beside it. */
const OF_OTHERS =
  /(?<!\p{L})(?:with|including|incl|inclusive|plus|without|excluding|excl|except|left|remain\p{L}*|over budget|under budget|if|would|could|more than|less than|yesterday|mit|ohne|inklusive|inkl|wenn|übrig|gestern)(?!\p{L})/iu;
const OF_ALL = String.raw`(?:the |this |that |diese[nrs]? |die |der |das |den )?(?:all|alles?|total|sum|average|moment|trip|reise|month|monat|week|woche|year|jahr|whole|everything|it|them|us|you|far|now|march|january|february|april|may|june|july|august|september|october|november|december|januar|februar|märz|mai|juni|juli|oktober|dezember|\d{4})`;
/** "300 EUR on food" is of food, "900 EUR for the trip" of all. */
const OF_ONE = new RegExp(
  String.raw`^\s*(?:(?:for|on|in|at|by|to|from|für|im|bei|von|an) (?!${OF_ALL}(?!\p{L}))|per |each |an? (?!all)|pro |je |days? |\/)`,
  'iu',
);
const ABOUT = /(?:about|around|roughly|nearly|almost|some|circa|ca\.|etwa|rund|fast|ungefähr|~)\s*[€$£¥]?$/iu;
const OF_IT = /^\s*(of (it|the total|the whole|all|the (money|spending|sum|budget|costs?)|everything))\b/i;

interface Token {
  n: number;
  unit: string;
  decimals: number;
  /** The number as it stands in the text, to be replaced. */
  text: string;
  at: number;
  before: string;
  after: string;
  sentence: string;
}

function* tokens(text: string): Generator<Token> {
  for (const m of text.matchAll(TOKEN)) {
    const { sign = '', number, unit: after = '', word } = m.groups ?? {};
    const own = number ?? word ?? '';
    const unit = canonical(
      (sign === '' ? after : sign).trim().replace(/^[a-z]{3}$/i, (u) => u.toUpperCase()),
    );
    const n = number === undefined ? (SMALL[own.toLowerCase()] ?? 0) : digits(number, unit);
    if (n === null) continue;
    const start = Math.max(text.lastIndexOf('. ', m.index), text.lastIndexOf('\n', m.index)) + 1;
    const end = text.slice(m.index).search(/[.!?](\s|$)/);
    yield {
      ...{ n, unit },
      decimals: /[.,](\d{1,2})$/.exec(own)?.[1]?.length ?? 0,
      text: own,
      at: m.index + sign.length,
      before: text.slice(start, m.index),
      after: text.slice(m.index + m[0].length),
      sentence: text.slice(start, end < 0 ? undefined : m.index + end + 1),
    };
  }
}

const rounded = (n: number, places: number): number => {
  const scale = 10 ** places;
  return Math.floor(tidy(Math.abs(n) * scale) + 0.5) / scale;
};

type Verdict = { now: string } | { fault: string } | null;

const ofOthers = (t: Token): boolean => OF_OTHERS.test(t.sentence) || OF_ONE.test(t.after);
function contradicts(t: Token, what: string, right: number[]): Verdict {
  const all = [...new Set(right)].slice(0, 3).map((n) => `${sayNumber(Math.abs(n), t.unit)} ${t.unit}`);
  return {
    fault: `it says ${t.text} ${t.unit}, and ${what} ${all.join(' or ')}. Leave the number out or put it right`,
  };
}

/** The numbers of a view that its texts are held against. */
export class Agreement {
  readonly #all: Countable[];
  readonly #given: Set<string>;
  readonly #sums: Sum[];
  /** The numbers that the bot typed into stats, by the id of the block. */
  readonly #stats: ReadonlyMap<string, Amount>;
  /** What two of its amounts make, which code would have worked out. */
  readonly #between: Amount[];

  constructor(view: View) {
    this.#all = countables(view);
    this.#given = given(view);
    this.#sums = moneySums(view);
    this.#stats = new Map(
      view.blocks.flatMap((b): [string, Amount][] => {
        const v = b.type === 'stat' && !isWorked(b.value) ? amountOf(b.value) : null;
        if (v === null || b.type !== 'stat') return [];
        return [[b.id, { n: v.n, unit: canonical(v.unit === '' ? (b.unit ?? '') : v.unit) }]];
      }),
    );
    const whole = this.#sums.filter((x) => x.whole);
    this.#between = between([...this.#stats.values(), ...whole]).filter((a) => a.unit !== '');
  }

  /** Marks a stat over what one of the others leaves of a sum, or over a sum itself. */
  stat(id: string, path: string, report: Report): void {
    const own = this.#stats.get(id);
    if (own === undefined || own.unit === '') return;
    const others = [...this.#stats].filter(([k, a]) => k !== id && a.unit === own.unit).map(([, a]) => a.n);
    const sums = this.#sums.filter((x) => x.whole && x.unit === own.unit).map((x) => x.n);
    const made = [...sums, ...sums.flatMap((n) => others.map((o) => tidy(o - n)))];
    if (made.includes(own.n)) report.typed(path);
  }

  /** A text with its numbers put right. A number that contradicts the rows is a fault. */
  text(text: string, path: string, report: Report): string {
    let out = text;
    // From the last to the first, so that the places of the others stay.
    for (const t of [...tokens(text)].reverse()) {
      const v = t.unit === '' ? this.#count(t) : this.#amount(t, path, report);
      if (v === null) continue;
      if ('now' in v)
        out = report.mended(path, 'counted', out.slice(0, t.at) + v.now + out.slice(t.at + t.text.length));
      else report.fault(path, 'wrong_number', v.fault, { sentence: t.sentence });
    }
    return out;
  }

  #amount(t: Token, path: string, report: Report): Verdict {
    if (this.#given.has(`${tidy(t.n)} ${t.unit}`)) return null;
    const alike = [
      ...this.#all.filter((c) => c.unit === t.unit),
      ...this.#sums.filter((c) => c.unit === t.unit).map((c) => ({ ...c, nouns: ['sum'] })),
    ];
    const equals = (c: { n: number }): boolean => rounded(c.n, t.decimals) === t.n;
    if (alike.some(equals) || this.#between.some((c) => c.unit === t.unit && equals(c))) {
      report.typed(path);
      return null;
    }
    const near = alike.find((c) => c.whole !== false && Math.abs(Math.abs(c.n) - t.n) < 10 ** -t.decimals);
    if (near !== undefined) return { now: sayNumber(rounded(near.n, t.decimals), t.unit, t.decimals) };
    if (t.unit === '%') {
      const [share] = alike.filter((c) => c.nouns.some((x) => x.startsWith('share')));
      return OF_IT.test(t.after) && share !== undefined ? contradicts(t, 'the rows make', [share.n]) : null;
    }
    const sums = alike.filter((c) => c.whole && c.nouns.some((x) => x.startsWith('sum'))).map((c) => c.n);
    const [sum] = sums;
    if (sum === undefined || !TOTAL_WORDS.test(t.sentence) || ofOthers(t)) return this.#range(t);
    if (ABOUT.test(t.before) && sums.some((n) => Math.abs(n - t.n) <= Math.abs(n) * 0.05)) return null;
    return contradicts(t, 'the rows add up to', sums);
  }

  /** "from 240 to 301 EUR": where one end is a value of the rows, so must be the other. */
  #range(t: Token): Verdict {
    const [, low] =
      /\b(?:from|between)\s+[€$£¥]?(\d[\d.,]*)(?:\s?\S{1,3})?\s+(?:to|and)\s+$/i.exec(t.before) ?? [];
    if (low === undefined || !this.#given.has(`${tidy(digits(low, t.unit) ?? 0)} ${t.unit}`)) return null;
    return {
      fault: `it says up to ${t.text} ${t.unit}, and no row holds that. Leave the range out or put it right`,
    };
  }

  #count(t: Token): Verdict {
    const said = /^\s*((?:[\p{L}\p{M}'’-]+\s*){1,3})/u.exec(t.after)?.[1] ?? '';
    const words = wordsOf(said).map(stem);
    const named = (c: Countable): number => words.findIndex((w) => c.nouns.includes(w));
    const alike = this.#all.filter((c) => c.unit === '' && named(c) >= 0);
    if (alike.length === 0 || alike.some((c) => c.n === t.n)) return null;
    const fault = (c: Countable): Verdict => ({
      fault: `it says ${t.text}, and the rows make ${sayNumber(c.n)}. Leave the number out or put it right`,
    });
    const phrased = alike.find((c) => c.phrase !== '' && fold(t.after).trimStart().startsWith(c.phrase));
    if (phrased !== undefined) return fault(phrased);
    const whole = alike.filter((c) => c.whole);
    const [one] = whole;
    if (one === undefined) return null;
    if (whole.every((c) => t.n > c.n)) return fault(one);
    const noun = wordsOf(said)[named(one)] ?? '';
    const rest = t.after.slice(fold(t.after).indexOf(noun) + noun.length);
    const complete =
      ALL_BEFORE.test(t.before) || ALL_AFTER.test(rest) || (t.before.trim() === '' && ENDS.test(rest));
    return complete && whole.length === 1 ? fault(one) : null;
  }
}

const TOTAL_ROW = /^(the )?(grand |sub-?)?(total|sum|in all|in total|altogether|all together)$/i;

/** A row that a bot added up itself becomes a sum that code works out. */
export function withoutTotalRows(view: View, report: Report): View {
  const blocks = view.blocks.map((b): Block => {
    if (b.type === 'table') {
      const [first] = b.columns;
      const isTotal = (cells: Row): boolean =>
        first !== undefined && TOTAL_ROW.test(textOf(cells[first.key]).trim());
      const found = b.rows.filter((r) => isTotal(r.cells));
      if (found.length !== 1 || b.rows.length < 3) return b;
      const summed = b.columns
        .filter((c) => c !== first && c.kind !== 'percent' && c.kind !== 'share' && c.kind !== 'score')
        .filter((c) => amountOf(found[0]?.cells[c.key]) !== null)
        .map((c) => c.key);
      const rows = b.rows.filter((r) => !found.includes(r));
      return report.mended(`blocks.${b.id}.rows`, 'total_row', {
        ...b,
        rows,
        total: [...new Set([...(b.total ?? []), ...summed])],
      });
    }
    if (b.type !== 'list') return b;
    const at = b.rows.findIndex(
      (r) => TOTAL_ROW.test(r.title.trim()) && amountOf(isWorked(r.end) ? undefined : r.end) !== null,
    );
    const row = b.rows[at];
    if (row === undefined || b.rows.length < 3) return b;
    const end: Value = {
      rule: 'sum',
      of: { block: b.id, field: 'end' },
      where: { field: 'title', not: row.title },
      ...unitOf(amountOf(row.end as Json)?.unit ?? b.unit),
    };
    const rows = b.rows.map((r, i): ListRow => (i === at ? { ...r, end } : r));
    return report.mended(`blocks.${b.id}.rows[${at}].end`, 'total_row', { ...b, rows });
  });
  return { ...view, blocks };
}
const unitOf = (unit: string | undefined): { unit?: string } =>
  unit === undefined || unit === '' ? {} : { unit };

/** Words of a label that name what is worked out. */
const RULE_WORDS: readonly [RegExp, Rule][] = [
  [
    /(?<!\p{L})(total|sum|altogether|in all|all together|adds up|summe|insgesamt|gesamt\p{L}*|zusammen|totale|totaal)(?!\p{L})/iu,
    'sum',
  ],
  [/\b(cheapest|lowest|least|smallest|minimum)\b/i, 'min'],
  [/\b(dearest|highest|largest|biggest|most expensive|maximum)\b/i, 'max'],
  [/\b(average|mean)\b/i, 'mean'],
];
/** Words that make a sum only where nothing beside them says of what: "Spent so far", and not "Spent on food". */
const SPENT = /(?<!\p{L})(spent|spending|paid|costs?|ausgegeben|bezahlt|gezahlt|ausgaben|kosten)(?!\p{L})/iu;
const RULE_WORD =
  /^(total|sum|altogether|adds?|up|cheapest|lowest|least|smallest|minimum|dearest|highest|largest|biggest|most|expensive|maximum|average|mean|price|costs?|spent|spending|paid|amount|value|on|so|far|until|now|yet|summe|insgesamt|gesamt\p{L}*|zusammen|bisher|bis|jetzt|ausgegeben|bezahlt|gezahlt|ausgaben|kosten|totale|totaal)$/u;
/** Whether a label says nothing but what is worked out, so that it is of all the rows. */
const isPlain = (label: string, things: readonly string[]): boolean =>
  wordsOf(label).every((w) => EMPTY_WORDS.has(w) || RULE_WORD.test(w) || things.includes(stem(w)));

/** A typed total becomes the rule. Where its label says that it is of a part of the rows, the bot has to say which. */
function byRule(b: Extract<Block, { type: 'stat' }>, value: Worked, view: View, report: Report): Block {
  const path = `blocks.${b.id}.value`;
  const list = view.blocks.find((x) => x.id === value.of?.block);
  const got = workOut(value, (list && blockRows(view, list)) ?? [], {}, list);
  const typed = amountOf(isWorked(b.value) ? undefined : b.value)?.n;
  const things = list === undefined ? [] : nounOf(ownTitle(list));
  const plain = isPlain(b.label ?? '', things);
  if (plain || (!failed(got) && got.result === typed)) return report.mended(path, 'counted', { ...b, value });
  const says = `it is worked out from the rows: send ${JSON.stringify({ ...value, where: { field: '...', is: '...' } })}, or without \`where\` for all of them`;
  return report.fault(path, 'typed_count', says) ?? b;
}

/** A total, a count or a progress that a bot typed is worked out, where it is plain from which rows. */
export function countedByCode(view: View, report: Report): View {
  const lists = view.blocks.filter((b) => b.type === 'list' || b.type === 'table');
  const aside = <B extends Block>(b: B): B => {
    if (b.type !== 'list' && b.type !== 'table') return b;
    const path = `blocks.${b.id}.aside`;
    const given = typeof b.aside === 'number' ? String(b.aside) : b.aside;
    if (typeof given !== 'string') return b;
    const [, done, of, words = ''] =
      /^(\d+)\s*(?:of|\/)\s*(\d+)(?:\s+([\p{L} ]{1,40}))?$/u.exec(given.trim()) ?? [];
    if (done !== undefined && of !== undefined && b.rows.some((r) => 'done' in r || r.state !== undefined))
      return report.mended(path, 'counted', {
        ...b,
        aside: { rule: 'progress', of: { block: b.id }, ...unitOf(words) },
      });
    const [, n, unit = ''] = /^(\d+)(?:\s+([\p{L} ]{1,40}))?$/u.exec(given.trim()) ?? [];
    const rows = blockRows(view, b)?.length ?? 0;
    if (n === undefined || Number(n) === rows) return b;
    const hidden = Number(/^(\d+) more\b/.exec(b.more ?? '')?.[1] ?? 0);
    if (Number(n) === rows + hidden) return b;
    const counts =
      unit === '' || /^(rows?|items?|in all|entries)$/i.test(unit) || nounOf(b.title).includes(stem(unit));
    if (Number(n) > rows && counts)
      return (
        report.fault(
          path,
          'cut_unsaid',
          `it says ${n} and there are ${rows} rows. Send every row; code cuts them and says so`,
        ) ?? b
      );
    if (!counts) return b;
    return report.mended(path, 'counted', {
      ...b,
      aside: { rule: 'count', of: { block: b.id }, ...unitOf(unit) },
    });
  };
  const blocks = view.blocks.map((b): Block => {
    if (b.type !== 'stat') return aside(b);
    const typed = isWorked(b.value) ? null : amountOf(b.value);
    if (typed === null) return b;
    const unit = typed.unit === '' ? (b.unit ?? '') : typed.unit;
    const words = `${b.label ?? ''} ${b.unit ?? ''}`;
    const own = RULE_WORDS.find(([w]) => w.test(words))?.[1];
    const rule = own ?? (SPENT.test(b.label ?? '') && isPlain(b.label ?? '', []) ? 'sum' : undefined);
    if (rule !== undefined && (rule === 'sum' || unit !== '')) {
      const sums = moneySums(view).filter((x) => x.whole && (unit === '' || x.unit === canonical(unit)));
      const fields =
        rule === 'sum'
          ? sums.map(({ block, field }) => ({ block, field }))
          : lists.flatMap((l) => sumsOf(l, unit).map((field) => ({ block: l.id, field })));
      const same = sums.find((x) => x.n === typed.n);
      const of = fields.length === 1 ? fields[0] : same && { block: same.block, field: same.field };
      if (of !== undefined) return byRule(b, { rule, of, ...unitOf(unit) }, view, report);
    }
    if (!Number.isInteger(typed.n) || amountUnit(unit)) return b;
    return countOf(b, view, report);
  });
  return { ...view, blocks };
}
const amountUnit = (unit: string): boolean => /^([€$£¥%°×]|[A-Z]{3}\b)/.test(unit);

/** The fields of a list or a table whose cells are all amounts of one unit. */
function sumsOf(b: Block, unit: string): string[] {
  if (b.type === 'table')
    return b.columns
      .filter((c) => c.kind === 'money' && (c.unit === undefined || canonical(c.unit) === canonical(unit)))
      .map((c) => c.key);
  if (b.type !== 'list') return [];
  const ends = b.rows.map((r) => (isWorked(r.end) ? null : amountOf(r.end)));
  const fits = (a: Amount | null): boolean =>
    a !== null && canonical(a.unit === '' ? (b.unit ?? '') : a.unit) === canonical(unit);
  return ends.length > 1 && unit !== '' && ends.every(fits) ? ['end'] : [];
}

/** "Tasks 5" beside a list of tasks. What counts only some of the rows needs the bot to say which. */
function countOf(b: Extract<Block, { type: 'stat' }>, view: View, report: Report): Block {
  const all = wordsOf(`${b.label ?? ''} ${b.unit ?? ''}`)
    .filter((w) => !EMPTY_WORDS.has(w) && w !== 'number' && w !== 'total')
    .map(stem);
  for (const list of view.blocks) {
    if (!COUNTED.includes(list.type)) continue;
    const title = wordsOf(ownTitle(list) ?? '')
      .filter((w) => !EMPTY_WORDS.has(w))
      .map(stem);
    const [noun] = nounOf(ownTitle(list));
    if (noun === undefined || !all.includes(noun)) continue;
    const path = `blocks.${b.id}.value`;
    if (all.every((w) => title.includes(w)))
      return report.mended(path, 'counted', { ...b, value: { rule: 'count', of: { block: list.id } } });
    const rule = `{"rule":"count","of":${JSON.stringify(list.id)},"where":{"field":"...","is":"..."}}`;
    report.fault(path, 'typed_count', `a count is worked out from the rows: send ${rule}`);
    return b;
  }
  return b;
}

const SHARE_WORDS = /\b(share|split|part|portion|of (the )?(total|whole|all|it)|%)/i;

/** Shares of one whole make 100. */
export function checkShares(view: View, report: Report): void {
  const check = (path: string, values: (Json | undefined)[], key?: string): void => {
    const found = values.flatMap((v) => amountOf(v) ?? []);
    if (found.length < 2 || found.length < values.length || found.some((a) => a.n < 0)) return;
    const sum = tidy(found.reduce((s, a) => s + a.n, 0));
    if (Math.abs(sum - 100) <= Math.max(1, found.length / 2)) return;
    report.fault(
      path,
      'wrong_shares',
      `the shares make ${sayNumber(sum)}%, not 100%. Send the amounts, and let {"rule":"share"} or a column of the kind share work them out`,
      key === undefined ? {} : { key },
    );
  };
  for (const b of view.blocks) {
    if (b.type === 'table')
      for (const c of b.columns)
        if ((c.kind === 'percent' || c.unit === '%') && SHARE_WORDS.test(c.title) && c.title !== '%')
          check(
            `blocks.${b.id}.columns`,
            b.rows.map((r) => r.cells[c.key]),
            c.key,
          );
    if (b.type === 'list') {
      const percent = (v: Value | undefined): v is string =>
        typeof v === 'string' && /^\d+([.,]\d+)?\s?% of (it|the total|all|the whole)$/.test(v);
      const notes = b.rows.map((r) => r.endNote);
      const ends = b.rows.map((r) => r.end);
      for (const [list, key] of [[notes, 'endNote'] as const, [ends, 'end'] as const])
        if (list.length > 1 && list.every(percent))
          check(
            `blocks.${b.id}.rows`,
            list.map((v) => v.replace(/%.*/, '%')),
            key,
          );
      if (SHARE_WORDS.test(b.title ?? '') && ends.every((v) => typeof v === 'string' && /%$/.test(v)))
        check(`blocks.${b.id}.rows`, ends as string[], 'end');
    }
    if (
      b.type === 'chart' &&
      b.unit === '%' &&
      b.kind === 'bars' &&
      b.series.length === 1 &&
      SHARE_WORDS.test(b.title ?? '')
    )
      check(`blocks.${b.id}.series`, b.series[0]?.values ?? []);
  }
}

interface Said {
  block: string;
  path: string;
  title: string;
  row: Row;
}

/** Fields of two rows of one name that must hold the same. */
const FACTS = ['at', 'until', 'end', 'price', 'cost', 'amount'];

/** The same thing told twice in one view, with two times or two prices (R-406, point 7). */
export function checkCopies(view: View, report: Report): void {
  const all = view.blocks.flatMap((b): Said[] => {
    if (!['list', 'table', 'timeline', 'calendar'].includes(b.type)) return [];
    if (b.type === 'calendar' && b.rows !== undefined) return [];
    const name = b.type === 'table' ? (b.columns[0]?.key ?? 'title') : 'title';
    const rows = blockRows(view, b) ?? [];
    return rows.map((row, i) => ({
      block: b.id,
      path: `blocks.${b.id}.rows[${i}]`,
      title: fold(textOf(row[name])).trim(),
      row,
    }));
  });
  const byTitle = Map.groupBy(
    all.filter((s) => s.title.length > 2),
    (s) => s.title,
  );
  for (const group of byTitle.values()) {
    const [first] = group;
    if (first === undefined) continue;
    for (const other of group.slice(1)) {
      if (other.block === first.block) continue;
      const key = FACTS.find((k) => differs(first.row[k], other.row[k]));
      if (key === undefined) continue;
      // The same name on two days is two things.
      const [a, b] = [momentOf(first.row['at'])?.day, momentOf(other.row['at'])?.day];
      if (typeof a === 'number' && typeof b === 'number' && a !== b) continue;
      const says = `${key} is ${textOf(other.row[key])} here and ${textOf(first.row[key])} in the block ${first.block}. Tell it once, or the same twice`;
      report.fault(`${other.path}.${key}`, 'two_copies', says, { row: other.title });
    }
  }
}

function differs(a: Json | undefined, b: Json | undefined): boolean {
  if (isEmpty(a) || isEmpty(b) || same(a, b)) return false;
  const [s, t] = [momentOf(a), momentOf(b)];
  if (s !== null && t !== null) {
    if (s.minute !== null && t.minute !== null && s.minute !== t.minute) return true;
    return s.day !== null && t.day !== null && s.day !== t.day;
  }
  const [x, y] = [amountOf(a), amountOf(b)];
  return x !== null && y !== null && canonical(x.unit) === canonical(y.unit) && x.n !== y.n;
}

const MONTHS = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
];
const RANGE =
  /\b(\d{1,2}) (?:to|–|-|until) (\d{1,2}) (january|february|march|april|may|june|july|august|september|october|november|december)\b/i;

/** "12 to 19 March" over a calendar that runs from the 12th to the 18th takes the days of the calendar. */
export function withRange(text: string, view: View, path: string, report: Report): string {
  const [all, from, to, month = ''] = RANGE.exec(text) ?? [];
  if (all === undefined) return text;
  const spans = view.blocks.flatMap((b) => {
    if (b.type !== 'calendar' || b.kind !== 'week') return [];
    const [a, z] = [momentOf(b.from)?.day, momentOf(b.to)?.day];
    return typeof a === 'number' && typeof z === 'number' ? [[dayText(a), dayText(z)] as const] : [];
  });
  const [span] = spans;
  if (span === undefined || spans.length !== 1) return text;
  const [a, z] = span.map((d) => ({ day: Number(d.slice(8)), month: Number(d.slice(5, 7)) }));
  if (
    a === undefined ||
    z === undefined ||
    a.month !== z.month ||
    MONTHS[a.month - 1] !== month.toLowerCase()
  )
    return text;
  if (a.day === Number(from) && z.day === Number(to)) return text;
  // Another range of the same month may be another thing: only one that shares an end is this one.
  if (a.day !== Number(from) && z.day !== Number(to)) return text;
  return report.mended(
    path,
    'counted',
    text.replace(
      all,
      all.replace(/\d{1,2}/, String(a.day)).replace(/(\D)\d{1,2}( \p{L}+)$/u, `$1${z.day}$2`),
    ),
  );
}
