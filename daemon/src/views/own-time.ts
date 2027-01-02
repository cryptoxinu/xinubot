import type { Block, View } from '@xinu/proto';
import type { CheckContext } from './check.ts';
import { momentOf } from './numbers.ts';
import type { Report } from './report.ts';

/**
 * A time that names its zone, "2027-03-11T01:00Z", stands in a calendar as the clock on the owner's wall shows it:
 * "2027-03-10T17:00". So what counts, marks and draws it all have it on one day. Where no calendar draws it, it keeps its
 * zone.
 */
export function inOwnTime(view: View, { zone }: Pick<CheckContext, 'zone'>, report: Report): View {
  const drawn = new Set(view.blocks.flatMap((b) => (b.type === 'calendar' ? [b.id, b.rows] : [])));
  const blocks = view.blocks.map((b): Block => {
    if (!drawn.has(b.id)) return b;
    const all = <R extends object>(rows: readonly R[], key: string): R[] =>
      rows.map((r, i) => ownRow(r, `blocks.${b.id}.${key}[${i}]`, zone, report));
    if (b.type === 'list') return { ...b, rows: all(b.rows, 'rows') };
    if (b.type === 'table') return { ...b, rows: all(b.rows, 'rows') };
    if (b.type === 'timeline') return { ...b, events: all(b.events, 'events') };
    return b.type === 'calendar' && b.events !== undefined ? { ...b, events: all(b.events, 'events') } : b;
  });
  return { ...view, blocks };
}

const STARTS = ['at', 'from', 'day', 'date'];
const TIMES = [...STARTS, 'until', 'to'];

function ownRow<R extends object>(row: R, path: string, zone: string, report: Report): R {
  const now = { ...row } as Record<string, unknown>;
  const textAt = (key: string): string => (typeof now[key] === 'string' ? now[key] : '');
  // An end may say its time alone, and is of the day of the start then.
  const day = STARTS.map((k) => momentOf(textAt(k))?.day).find((d) => typeof d === 'number') ?? null;
  for (const key of TIMES) {
    const own = wallClock(textAt(key), day, zone);
    if (own !== null) now[key] = report.mended(`${path}.${key}`, 'read_as', own);
  }
  const { cells } = now;
  if (typeof cells === 'object' && cells !== null)
    now['cells'] = ownRow(cells, `${path}.cells`, zone, report);
  return now as R;
}

/** The time in this zone, or null for a text that names none or no day. */
function wallClock(text: string, day: number | null, zone: string): string | null {
  const m = momentOf(text);
  const on = m?.day ?? day;
  if (m === null || m.minute === null || m.offset === null || on === null) return null;
  const at = (on * 1440 + m.minute - m.offset) * 60_000;
  const there = Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(zone);
  const clock = there.toPlainTime().toString({ smallestUnit: 'minute' });
  return m.day === null ? clock : `${there.toPlainDate().toString()}T${clock}`;
}
