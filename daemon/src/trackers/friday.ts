import type { Labels, TableCard } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { dayOf, dayStart, ownerZone } from '../engine/zone.ts';
import type { JobParts, JobRunner } from '../scheduler/registries.ts';
import { findAutomation } from '../scheduler/rows.ts';
import type { Store } from '../store/index.ts';
import { PIPELINE } from './contact.ts';
import { labelsOfRows } from './query.ts';
import { findCollection, isBlank, liveRows, revisionsOf } from './rows.ts';
import { requireSight } from './store.ts';
import { type RowOf, isEmpty, textOf } from './types.ts';

export const FRIDAY_JOB = 'pipeline.friday';
/** Nobody was in touch for so many days. */
const QUIET_DAYS = 14;
const WEEK_DAYS = 7;
/** With these it is over, so nothing is late. */
const OVER = 'passed';

interface Line {
  row: RowOf;
  why: string;
  what: string;
}
/** The stage that a row had before the first change since then. Undefined: it has the same, or is new. */
function stageBefore(r: Reader, row: RowOf, since: number): string | undefined {
  const changes = revisionsOf(r, row.id).filter(
    (x) => x.at >= since && !isBlank(x) && x.before !== null && 'stage' in (x.after ?? {}),
  );
  const [first] = changes;
  if (first === undefined) return undefined;
  const was = textOf(first.before?.['stage']);
  return was === textOf(row.data['stage']) ? undefined : was;
}

/** What the owner looks at once a week (rule 22): out of the rows and their history, with no model. Null: there is nothing. */
export function weekOf(
  r: Reader,
  o: { space: string; bot: string; now: number },
): { card: TableCard; labels: Labels } | null {
  const c = findCollection(r, o.space, PIPELINE);
  if (c === null) return null;
  requireSight(r, c, PIPELINE, o.bot);
  const zone = ownerZone(r);
  const today = dayOf(o.now, zone).name;
  const quietSince = dayOf(dayStart(o.now, zone, -QUIET_DAYS), zone).name;
  const weekAgo = dayStart(o.now, zone, -WEEK_DAYS);
  const [late, quiet, moved]: [Line[], Line[], Line[]] = [[], [], []];
  for (const row of liveRows(r, c)) {
    const { stage, next_step: step, next_step_due: due, last_contact: last } = row.data;
    const before = stageBefore(r, row, weekAgo);
    if (before !== undefined)
      moved.push({
        ...{ row, why: 'Stage changed' },
        what: `${before === '' ? 'none' : before} → ${textOf(stage) || 'none'}`,
      });
    if (stage === OVER) continue;
    if (textOf(due) !== '' && textOf(due) < today)
      late.push({ row, why: 'Overdue', what: `${textOf(step) || 'the next step'}, due ${textOf(due)}` });
    // Whom nobody was ever in touch with counts from the day on which they came into the list.
    const since = isEmpty(last) ? dayOf(createdAt(r, row.id), zone).name : textOf(last);
    if (since < quietSince)
      quiet.push({
        ...{ row, why: `No contact in ${QUIET_DAYS} days` },
        what: isEmpty(last) ? 'none yet' : `last on ${since}`,
      });
  }
  const byDay = (field: string) => (a: Line, b: Line) =>
    textOf(a.row.data[field]).localeCompare(textOf(b.row.data[field]));
  const lines = [...late.sort(byDay('next_step_due')), ...quiet.sort(byDay('last_contact')), ...moved];
  if (lines.length === 0) return null;
  return {
    card: {
      title: 'Your investors this week',
      columns: ['What', 'Firm', 'Contact', 'More'],
      rows: lines.map(({ row, why, what }) => [
        ...[why, textOf(row.data['firm']), textOf(row.data['contact']), what],
      ]),
      ...{ tracker: PIPELINE, space: o.space, records: lines.map(({ row }) => row.id) },
    },
    labels: labelsOfRows(r, c, [...new Set(lines.map(({ row }) => row))]),
  };
}
const createdAt = (r: Reader, id: string): number =>
  Number(r.prepare('SELECT created_at FROM records WHERE id = ?').get([id])?.['created_at']);

export const fridayJob =
  (store: () => Store): JobRunner =>
  (i) =>
    Promise.try(() =>
      store().readTx((r) => {
        const s = findAutomation(r, { bot: i.bot, slug: i.automation });
        const week = s === null ? null : weekOf(r, { space: s.space, bot: s.bot, now: i.now });
        return week === null
          ? { result: 'nothing' }
          : { result: 'report', card: { kind: 'table', body: week.card }, labels: week.labels };
      }),
    );
export const fridayParts: JobParts = {
  describe: () => [
    {
      text: `Lists the investors whose next step is overdue, those with whom nobody was in touch for ${QUIET_DAYS} days, and the stages that changed in the week. It reads only your pipeline, and asks no model.`,
    },
  ],
};
