import type { Block, View } from '@xinu/proto';
import { cutRows } from './cut.ts';
import { sayValue } from './derive.ts';
import { shortened } from './form.ts';
import { clockOf } from './numbers.ts';
import { stateOf } from './rows.ts';

const MOST = 2000;

/**
 * The title and the lead in words, for an app that does not know this card yet, and for whoever reads it aloud. What
 * code has to say, a part left out or play money, stands in it too.
 */
export function fallbackOf(view: View): string {
  const lead = view.blocks.find((b) => b.id === view.lead) ?? view.blocks[0];
  const out = view.blocks.flatMap((b) => (b.type === 'left_out' && b !== lead ? [b.text] : []));
  const ours = [...out, ...(view.fixed ?? []).flatMap((f) => f.text ?? [])].join('\n');
  const said = [view.title, ...(lead === undefined ? [] : inWords(view, lead))]
    .filter((l) => l !== '')
    .join('\n');
  const end = shorten(ours, MOST / 2);
  return [shorten(said, MOST - end.length - 1), end].filter((t) => t !== '').join('\n');
}
const shorten = (text: string, max: number): string => (text.length > max ? shortened(text, max) : text);

const joined = (...parts: (string | undefined)[]): string =>
  parts.filter((p) => p !== undefined && p !== '').join(' ');
const named = (name: string | undefined, said: string): string =>
  name === undefined || name === '' ? said : said === '' ? name : `${name}: ${said}`;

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
      const value = joined(sayValue(b.value, b.unit), goal, change === '' ? '' : `(${change})`);
      return [named(b.label, joined(value, sayValue(b.note), b.until))];
    }
    case 'list':
      return rows(view, b, (i) => {
        const r = b.rows[i];
        return r === undefined ? '' : row(joined(at(r.at), r.title), sayValue(r.end, b.unit), r.state);
      });
    case 'table':
      return rows(view, b, (i) => {
        const r = b.rows[i];
        if (r === undefined) return '';
        const [first, ...rest] = b.columns.map((c) => ({ c, v: r.cells[c.key] }));
        const say = ({ c, v }: NonNullable<typeof first>): string =>
          typeof v === 'boolean'
            ? `${c.title} ${v ? 'yes' : 'no'}`
            : typeof v === 'string' || typeof v === 'number'
              ? sayValue(v, c.unit)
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
    case 'chart':
    case 'section':
    case 'tabs':
    case 'columns':
    case 'strip':
    case 'picker':
    case 'slider':
    case 'stepper':
    case 'field':
    case 'timer':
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
  return [b.title ?? '', ...lines, ...(b.more === undefined ? [] : [b.more])];
}
