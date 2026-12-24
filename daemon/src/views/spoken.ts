import type { Json, JsonObject } from '@xinu/proto';
import { LOOK } from './aliases.ts';
import { isObject } from './form.ts';
import { sayAmount, saySpan } from './numbers.ts';
import { omit, textOf } from './rows.ts';

/** The words that stand in a part of a view, for where the part itself cannot be drawn. */

const MARKUP = /<(script|style|iframe)[\s\S]*?(<\/\1\s*>|$)|<[^>]*>/gi;
const isScalar = (v: Json | undefined): v is string | number =>
  (typeof v === 'string' && v.trim() !== '') || typeof v === 'number';
const DATE = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});
/** "2027-04-20T14:00" is "20 April 2027, 14:00"; any other text is as it was. */
function sayTime(text: string): string {
  const [, day, clock] = /^(\d{4}-\d\d-\d\d)(?:T(\d\d:\d\d)\S*)?$/.exec(text) ?? [];
  if (day === undefined || Number.isNaN(Date.parse(day))) return text;
  return `${DATE.format(Date.parse(day))}${clock === undefined ? '' : `, ${clock}`}`;
}
const plain = (v: string | number): string =>
  typeof v === 'number' ? sayAmount(v) : sayTime(v.replace(MARKUP, '').trim());

/** What does not speak to a reader. */
const SILENT =
  /^(id|type|kind|key|action|does|blob|picture|source|sources|sort|range|by|state|pick|keep|lead|when|where|html|x|y|w|h|lat|lon|min|max|step|value_id|done|checked|readAt|rule|of|marks|to|spark)$/;

/** Every word in a value, in its order. */
export function readable(v: Json): string {
  if (isScalar(v)) return plain(v);
  if (Array.isArray(v))
    return v
      .map(readable)
      .filter((s) => s !== '')
      .join(', ');
  if (!isObject(v) || 'rule' in v) return '';
  return Object.entries(v)
    .filter(([k]) => !SILENT.test(k) && !LOOK.test(k))
    .map(([, x]) => readable(x))
    .filter((s) => s !== '')
    .join(', ');
}

const headingOf = (key: string): string =>
  key
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .toLowerCase()
    .replace(/^\p{Ll}/u, (c) => c.toUpperCase());

/** "Pot 12 l", and a sentence as it is. */
export function sayField(key: string, v: Json): string {
  const said = readable(v);
  if (said === '' || v === true || v === false) return '';
  return typeof v === 'string' && said.length > 30 && said.includes(' ') ? said : `${headingOf(key)} ${said}`;
}

/** The words of a row: its title, and behind it what else it says. */
export function rowWords(row: JsonObject, before: string): string {
  const { title, rest } = partsOf(row);
  const said = [title, rest].filter((s) => s !== '').join(': ');
  return before === '' || said === '' ? said : `${before}: ${said}`;
}

const TITLES = ['title', 'name', 'label', 'text', 'question', 'task', 'event', 'item'];
function partsOf(row: JsonObject): { title: string; rest: string } {
  const flat: JsonObject = isObject(row['cells']) ? { ...row, ...row['cells'] } : row;
  const all = Object.entries(flat).filter(
    ([k, v]) => k !== 'cells' && !SILENT.test(k) && !LOOK.test(k) && readable(v) !== '',
  );
  const own = TITLES.find((k) => isScalar(flat[k])) ?? all.find(([, v]) => typeof v === 'string')?.[0];
  const rest = all
    .filter(([k]) => k !== own)
    .map(([k, v]) =>
      ['detail', 'end', 'endNote', 'at', 'until', 'note', 'tag', 'leg'].includes(k)
        ? readable(v)
        : sayField(k, v),
    );
  return { title: own === undefined ? '' : readable(flat[own] ?? null), rest: rest.join(', ') };
}

const LISTS = [
  'rows',
  'events',
  'stops',
  'options',
  'questions',
  'nodes',
  'items',
  'tabs',
  'entries',
  'data',
  'shapes',
];

/** A block that cannot be drawn as what it is, as a list of its rows or as a text. Undefined where it says nothing. */
export function inWords(b: JsonObject): JsonObject | undefined {
  const id = b['id'] ?? 'part';
  const title = readable(b['title'] ?? b['label'] ?? null).slice(0, 80);
  const key = LISTS.find((k) => Array.isArray(b[k]) && b[k].length > 0);
  const lanes = Array.isArray(b['lanes']) ? b['lanes'].filter(isObject) : [];
  const given = key === undefined ? lanes.flatMap(laneRows) : (b[key] as Json[]).map(rowFrom);
  const rows = (chartRows(b) ?? given).filter((r) => r['title'] !== '');
  if (rows.length > 0)
    return { type: 'list', id, ...(title === '' ? {} : { title }), rows: rows.slice(0, 200) };
  const { seconds, until } = b;
  const runs = typeof seconds === 'number' ? (seconds < 60 ? `${seconds} s` : saySpan(seconds / 60)) : until;
  const value = [b['value'] ?? runs, b['unit']].filter(isScalar).map(plain).join(' ');
  const text = ['strong', 'text', 'content', 'note', 'detail', 'description', 'caption', 'pictures']
    .map((k) => readable(b[k] ?? null))
    .filter((s) => s !== '')
    .join(' ');
  const said = [title === '' || value === '' ? title : `${title}: ${value}`, title === '' ? value : '', text]
    .filter((s) => s !== '')
    .join('. ');
  // A title alone is no answer.
  if (value === '' && text === '') return undefined;
  return { type: 'text', id, text: said.slice(0, 4000) };
}

function rowFrom(r: Json): JsonObject {
  if (!isObject(r)) return { title: readable(r).slice(0, 200) };
  const { title, rest } = partsOf(r);
  if (title === '') return { title: rest.slice(0, 200) };
  return { title: title.slice(0, 200), ...(rest === '' ? {} : { detail: rest.slice(0, 600) }) };
}

/** The things of a lane under its name; a lane with nothing in it says its name. */
function laneRows(lane: JsonObject): JsonObject[] {
  const { tokens } = lane;
  if (!Array.isArray(tokens) || tokens.length === 0) return [rowFrom(omit(lane, 'tokens'))];
  const group = readable(lane['title'] ?? null).slice(0, 80);
  return tokens.map((x) => ({ ...rowFrom(x), ...(group === '' ? {} : { group }) }));
}

/** A chart as its names, each with its numbers. */
function chartRows(b: JsonObject): JsonObject[] | undefined {
  const { x, series } = b;
  if (b['type'] !== 'chart' || !Array.isArray(x) || !Array.isArray(series)) return undefined;
  const all = series.filter(isObject);
  if (all.length === 0 || all.some((s) => !Array.isArray(s['values']) || s['values'].length !== x.length))
    return undefined;
  return x.map((name, i) => {
    const said = all.map((s) => {
      const v = (s['values'] as Json[])[i];
      const unit = textOf(s['unit'] ?? b['unit']);
      const amount = typeof v === 'number' ? sayAmount(v, unit) : 'not measured';
      return { name: textOf(s['name']), amount };
    });
    const [only] = said;
    if (said.length === 1 && only !== undefined) return { title: textOf(name), end: only.amount };
    return { title: textOf(name), detail: said.map((s) => `${s.name} ${s.amount}`).join(', ') };
  });
}
