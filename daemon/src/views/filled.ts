import type { Json, JsonObject } from '@xinu/proto';
import { isObject } from './form.ts';
import { dayText, momentOf } from './numbers.ts';
import type { Report } from './report.ts';
import { fold, omit, textOf } from './rows.ts';

/** What a chart and a calendar leave open and what stands in them already says (K90-8). */

const isNumber = (v: Json | undefined): boolean => typeof v === 'number' || v === null;
const pick = (o: JsonObject, keys: readonly string[]): Json | undefined => {
  const found = keys.find((k) => o[k] !== undefined);
  return found === undefined ? undefined : o[found];
};
const NAME_OF_POINT = ['x', 'label', 'name', 'date', 'day', 'title', 'category', 'time', 'month'];
const VALUE_OF_POINT = ['y', 'value', 'amount', 'count', 'v'];

/** `[{x: "Mon", y: 3}, ...]` as the names and the numbers. */
function points(list: Json): { x: Json[]; values: Json[] } | undefined {
  if (!Array.isArray(list) || list.length === 0 || !list.every(isObject)) return undefined;
  const x = list.map((p) => pick(p, NAME_OF_POINT));
  const values = list.map((p) => {
    const named = pick(p, VALUE_OF_POINT);
    if (named !== undefined) return named;
    const numbers = Object.values(p).filter((v) => typeof v === 'number');
    return numbers.length === 1 ? numbers[0] : undefined;
  });
  if (x.some((v) => v === undefined || typeof v === 'object') || !values.every(isNumber)) return undefined;
  return { x: x.map((v) => textOf(v)), values: values as Json[] };
}

const spelled = (v: Json): string => fold(textOf(v)).trim();

/**
 * The values of a labelled series in the order of the axis. Where its labels are not those of the axis none has a place,
 * and the check sends the chart back as uneven. Only an axis that the chart names itself may call all points otherwise.
 */
function onAxis(axis: Json, { x, values }: { x: Json[]; values: Json[] }, isOwn: boolean): Json[] {
  const names = Array.isArray(axis) ? axis.map(spelled) : [];
  const labels = x.map(spelled);
  if (names.length !== labels.length || labels.every((l, i) => l === names[i])) return values;
  const byLabel = new Map(labels.map((l, i) => [l, values[i] ?? null]));
  const isSame = byLabel.size === names.length && new Set(names).size === names.length;
  if (isSame && names.every((n) => byLabel.has(n))) return names.map((n) => byLabel.get(n) ?? null);
  return isOwn && !names.some((n) => byLabel.has(n)) ? values : [];
}

export function chartOf(b: JsonObject, path: string, report: Report): JsonObject {
  let out = { ...b };
  const name = textOf(out['title'] ?? out['unit']) || 'Value';
  const mended = (key: string, now: JsonObject): void => {
    out = report.mended(`${path}.${key}`, 'named', now);
  };
  // The numbers of the only series beside the block.
  if (out['series'] === undefined)
    for (const key of ['values', 'data', 'points', 'y']) {
      const v = out[key];
      if (!Array.isArray(v)) continue;
      const read = points(v);
      if (read !== undefined)
        mended(key, { ...omit(out, key), x: read.x, series: [{ name, values: read.values }] });
      else if (v.every(isNumber)) mended(key, { ...omit(out, key), series: [{ name, values: v }] });
      break;
    }
  let { series } = out;
  if (isObject(series)) {
    const all = Object.entries(series);
    if (all.every(([, v]) => Array.isArray(v)))
      mended('series', { ...out, series: all.map(([k, values]) => ({ name: k, values })) });
  } else if (Array.isArray(series) && series.length > 0 && series.every(isNumber))
    mended('series', { ...out, series: [{ name, values: series }] });
  ({ series } = out);
  if (Array.isArray(series)) {
    const list = series;
    const hasAxis = out['x'] !== undefined;
    const now = list.map((s, i): Json => {
      if (!isObject(s)) return s;
      const own: JsonObject = { ...s };
      const at = `${path}.series[${i}]`;
      const label = ['label', 'title', 'id', 'key'].find((k) => typeof own[k] === 'string');
      if (own['name'] === undefined && (label !== undefined || list.length === 1)) {
        own['name'] = report.mended(`${at}.name`, 'named', label === undefined ? name : (own[label] ?? ''));
        if (label !== undefined) Reflect.deleteProperty(own, label);
      }
      const key = ['data', 'points', 'y'].find((k) => own['values'] === undefined && Array.isArray(own[k]));
      const given = own[key ?? 'values'];
      const read = given === undefined ? undefined : points(given);
      if (key === undefined && read === undefined) return own;
      if (key !== undefined) Reflect.deleteProperty(own, key);
      if (read !== undefined && out['x'] === undefined) out['x'] = read.x;
      const values = read === undefined ? given : onAxis(out['x'] ?? null, read, hasAxis);
      own['values'] = report.mended(`${at}.${key ?? 'values'}`, 'named', values ?? null);
      return own;
    });
    out = { ...out, series: now };
  }
  return out;
}

/** Days in a row are a line, and names are bars. */
export function withKind(b: JsonObject, path: string, report: Report): JsonObject {
  const { x, kind } = b;
  if (kind !== undefined) return b;
  const inTime =
    Array.isArray(x) && x.length > 2 && x.every((v) => typeof v === 'string' && momentOf(v) !== null);
  return { ...b, kind: report.mended(`${path}.kind`, 'filled', inTime ? 'line' : 'bars') };
}

const weekday = (day: number): number => (((day + 3) % 7) + 7) % 7;
/** The first and the last day of the month that a day lies in. */
function monthOf(day: number): [number, number] {
  const [year = 0, month = 1] = dayText(day).split('-').map(Number);
  const at = (m: number): number => Date.UTC(year, m, 1) / 86_400_000;
  return [at(month - 1), at(month) - 1];
}

/** The days that a calendar shows, from what it is given of them and from its events. */
export function calendarOf(b: JsonObject, rows: Json[], path: string, report: Report): JsonObject {
  const dayIn = (v: Json | undefined): number | undefined => momentOf(v)?.day ?? undefined;
  const events = [...rows, ...(Array.isArray(b['events']) ? b['events'] : [])];
  const values = Array.isArray(b['values']) ? b['values'] : [];
  const days = [
    ...events.flatMap((e) => (isObject(e) ? (dayIn(e['at']) ?? []) : [])),
    ...values.flatMap((e) => (isObject(e) ? (dayIn(e['day']) ?? []) : [])),
  ];
  const [from, to, day] = [dayIn(b['from']), dayIn(b['to']), dayIn(b['day'])];
  const first = from ?? (days.length > 0 ? Math.min(...days) : (day ?? to));
  if (first === undefined) return b;
  const last = Math.max(to ?? first, ...days.filter((d) => d >= first), first);
  const out = { ...b };
  const fill = (key: string, v: Json): void => {
    if (out[key] === undefined) out[key] = report.mended(`${path}.${key}`, 'filled', v);
  };
  const span = last - first;
  fill('kind', span === 0 && to === undefined ? 'day' : weekday(first) + span < 7 ? 'week' : 'month');
  if (out['kind'] === 'day') {
    fill('day', dayText(first));
    return out;
  }
  if (from !== undefined && to !== undefined) return out;
  const month = out['kind'] === 'month';
  const low = month ? monthOf(first)[0] : first - weekday(first);
  const high = month ? monthOf(last)[1] : last + 6 - weekday(last);
  fill('from', dayText(low));
  fill('to', dayText(high));
  return out;
}
