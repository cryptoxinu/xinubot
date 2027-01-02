import type { Block, JsonObject, TableBlock, Value, View } from '@xinu/proto';
import { cutRows, sayUnshown } from './cut.ts';
import { sayLack, sayMissing, sayValue } from './derive.ts';
import { clockOf, dayIn, dayText, isMoney } from './numbers.ts';
import { cellIn } from './operands.ts';
import { isWorked, stateOf, textOf } from './rows.ts';
import { inWords as spokenOf } from './spoken.ts';
import { shortened } from './words.ts';

const MOST = 2000;

/**
 * The title and the lead in words, for an app that does not know this card yet, and for whoever reads it aloud. What
 * code has to say, a part left out or play money, stands in it too.
 */
export function fallbackOf(view: View): string {
  const lead = view.blocks.find((b) => b.id === view.lead) ?? view.blocks[0];
  const out = view.blocks.flatMap((b) => (b.type === 'left_out' && b !== lead ? [b.text] : []));
  const said = [view.title, ...(lead === undefined ? [] : inWords(view, lead))]
    .filter((l) => l !== '')
    .join('\n');
  return withNotes(view, said, out);
}

/** Rebuild the short answers and comparison from the stored view. The full answer stays on the page. */
export function opinionFallback(view: View): string {
  const lines = view.blocks.flatMap((b) =>
    b.type === 'list' && (b.id === 'both' || b.id === 'between')
      ? b.rows.map((r) => `${r.title}: ${r.detail ?? ''}`)
      : [],
  );
  const note = view.blocks.flatMap((b) => (b.type === 'text' && b.id === 'note' ? [b.text] : []));
  return withNotes(view, [view.title, ...lines].join('\n'), note);
}

function withNotes(view: View, said: string, notes: string[]): string {
  const ours = [...notes, ...(view.fixed ?? []).flatMap((f) => f.text ?? [])].join('\n');
  const end = shorten(ours, MOST / 2);
  return [shorten(said, MOST - end.length - 1), end].filter((t) => t !== '').join('\n');
}
const shorten = (text: string, max: number): string => (text.length > max ? shortened(text, max) : text);

const joined = (...parts: (string | undefined)[]): string =>
  parts.filter((p) => p !== undefined && p !== '').join(' ');
const named = (name: string | undefined, said: string): string =>
  name === undefined || name === '' ? said : said === '' ? name : `${name}: ${said}`;

/** "(1 cost not known)": a sum that lacks a row says so wherever it stands. */
const missing = (view: View, v: Value | undefined): string => inBrackets(sayMissing(v, view));
const inBrackets = (...said: string[]): string => {
  const all = said.filter((s) => s !== '').join(', ');
  return all === '' ? '' : `(${all})`;
};

const NO_CURRENCY = 'currency not known';
const NUMBERS = ['number', 'money', 'duration', 'percent', 'change', 'share', 'sum', 'score'];
const IN_MONEY = /^(?:[€$£¥]|[A-Z]{3})/;
/** The columns of money that do not say which, beside one that does. Nobody guesses it: `TableWords` in XinuKit does the same. */
function unsaidIn(b: TableBlock): ReadonlySet<string> {
  if (!b.columns.some((c) => NUMBERS.includes(c.kind ?? '') && IN_MONEY.test(c.unit ?? ''))) return new Set();
  const bare = b.columns.slice(1).filter((c) => (c.unit ?? '') === '');
  const money = bare
    .filter((c) => c.kind === 'money' && !c.title.split(/[\s,()]+/).some(isMoney))
    .filter((c) => b.rows.some((r) => typeof r.cells[c.key] === 'number'))
    .map((c) => c.key);
  const sums = bare.filter((c) => c.kind === 'sum' && c.of?.some((k) => money.includes(k)) === true);
  return new Set([...money, ...sums.map((c) => c.key)]);
}
/** A count of days is another tomorrow, and these words are kept; the date it runs to is not. */
function dateOf(view: View, v: Value): string | undefined {
  if (!isWorked(v) || v.rule !== 'until' || typeof v.a !== 'string') return undefined;
  const cell = cellIn(view, v.a);
  const text = cell === undefined ? v.a : textOf(cell.row[cell.field]);
  return dayIn(text) === null ? undefined : dateText(text);
}
/** "2026-12-24 15:10". */
function dateText(text: string): string {
  const day = dayIn(text);
  if (day?.day == null) return text;
  return day.minute === null ? dayText(day.day) : `${dayText(day.day)} ${clockOf(text)}`;
}
const say = (view: View, v: Value | undefined, unit?: string): string =>
  (v === undefined ? undefined : dateOf(view, v)) ?? joined(sayValue(v, unit), missing(view, v));

const LEFT = /^\s*\d[\d.,]*\s*(?:days?|weeks?|hours?|h|min(?:utes?)?|tage?|wochen?|stunden?|minuten?)\b/i;
/** What a stat says beside its moment: not the moment again, and not how long it is until then. */
function withUntil(said: string, until: string | undefined): string {
  if (until === undefined) return said;
  const moment = dateText(until);
  return moment.includes(said) || LEFT.test(said) ? moment : `${said}, ${moment}`;
}

const STATES: Partial<Record<string, string>> = { not_checked: 'not checked', problem: 'a problem' };
/** "Halden Tools: +11.2% (not checked)". */
const row = (title: string, end: string, state: string | undefined): string => {
  const how = STATES[state ?? ''];
  return `${named(title, end)}${how === undefined ? '' : ` (${how})`}`;
};

function inWords(view: View, b: Block): string[] {
  switch (b.type) {
    case 'text':
      return [joined(b.strong, b.text)];
    case 'left_out':
      return [b.text];
    case 'stat': {
      const change = sayValue(b.change);
      const goal = b.goal === undefined ? undefined : `of ${sayValue(b.goal, b.unit)}`;
      const value = joined(say(view, b.value, b.unit), goal, change === '' ? '' : `(${change})`);
      // What the goal or the change lacks, where the value has not said the same.
      const own = missing(view, b.value);
      const more = new Set([missing(view, b.goal), missing(view, b.change)].filter((m) => m !== own));
      return [named(b.label, joined(withUntil(joined(value, ...more), b.until), say(view, b.note)))];
    }
    case 'list':
      return rows(view, b, (i) => {
        const r = b.rows[i];
        return r === undefined
          ? ''
          : row(joined(at(r.at), r.title), joined(say(view, r.end, b.unit), say(view, r.endNote)), r.state);
      });
    case 'table': {
      const unsaid = unsaidIn(b);
      const foot = (b.total ?? []).flatMap((key, i) => {
        const [sum, title] = [b.foot?.[i], b.columns.find((c) => c.key === key)?.title ?? key];
        if (sum === undefined) return [];
        const currency =
          unsaid.has(key) && sum.unit === undefined && sum.result !== undefined ? NO_CURRENCY : '';
        return [`${title} in all: ${joined(sayValue(sum), inBrackets(currency, sayMissing(sum, view)))}`];
      });
      const lines = rows(view, b, (i) => {
        const r = b.rows[i];
        if (r === undefined) return '';
        const [first, ...rest] = b.columns.map((c) => ({ c, v: r.cells[c.key] }));
        const say = ({ c, v }: NonNullable<typeof first>): string =>
          typeof v === 'boolean'
            ? `${c.title} ${v ? 'yes' : 'no'}`
            : typeof v === 'string' || typeof v === 'number'
              ? joined(
                  sayValue(v, c.unit),
                  inBrackets(
                    typeof v === 'number' && unsaid.has(c.key) ? NO_CURRENCY : '',
                    sayLack(b, r.cells, c.key),
                  ),
                )
              : '';
        return row(
          first === undefined ? '' : say(first),
          rest
            .map(say)
            .filter((s) => s !== '')
            .join(', '),
          r.state,
        );
      });
      return [...lines, ...foot];
    }
    case 'timeline':
      return rows(view, b, (i) => {
        const e = b.events[i];
        return e === undefined ? '' : row(joined(at(e.at), e.title), '', e.state);
      });
    case 'calendar':
      return rows(view, b, (i) => {
        const e = b.events?.[i];
        return e === undefined ? '' : joined(b.kind === 'day' ? at(e.at) : e.at, e.title);
      });
    case 'choice': {
      const asked = b.questions?.[0]?.title;
      return [named(b.label, asked ?? (b.options ?? []).map((o) => o.title).join(', '))];
    }
    case 'media':
      return [b.title ?? '', ...b.pictures.flatMap((p) => p.caption ?? p.alt ?? []).slice(0, 3)];
    case 'board':
    case 'drawing':
    case 'map':
    case 'tree':
    case 'timer': {
      const said = spokenOf(b as unknown as JsonObject) as Block | undefined;
      if (said === undefined) return ['title' in b ? (b.title ?? '') : ''];
      return inWords({ ...view, blocks: view.blocks.map((x) => (x === b ? said : x)) }, said);
    }
    case 'chart':
    case 'section':
    case 'tabs':
    case 'columns':
    case 'strip':
    case 'picker':
    case 'slider':
    case 'stepper':
    case 'field':
    case 'button':
      return ['title' in b ? (b.title ?? '') : 'label' in b ? (b.label ?? '') : ''];
  }
}

const at = (time: string | undefined): string | undefined => (time === undefined ? undefined : clockOf(time));

/** The rows that the card shows, and what it says of the others. */
function rows(
  view: View,
  b: Extract<Block, { type: 'list' | 'table' | 'timeline' | 'calendar' }>,
  say: (index: number) => string,
): string[] {
  // A month is tints, and those have no words.
  const events = b.type !== 'calendar' || (b.events !== undefined && b.rows === undefined);
  const groups = events ? cutRows(view, b, { state: stateOf(view) }) : [];
  const lines = groups.flatMap((g) => [g.group, ...g.rows.slice(0, 12).map(say), g.line ?? '']);
  return [b.title ?? '', ...lines, ...(b.more === undefined ? [] : [b.more]), sayUnshown(view, b)];
}
