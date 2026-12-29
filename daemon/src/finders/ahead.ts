import { SPACES } from '../bots/names.ts';
import type { Reader } from '../engine/rows.ts';
import { dayOf } from '../engine/zone.ts';
import type { Tx } from '../store/index.ts';
import { PIPELINE } from '../trackers/contact.ts';
import { nameOf } from '../trackers/deadlines.ts';
import { TRIPS } from '../trackers/domains.ts';
import { liveRows } from '../trackers/rows.ts';
import { type Segment, segmentOf } from '../trackers/segments.ts';
import { textOf } from '../trackers/types.ts';
import { momentOf } from '../trackers/values.ts';
import type { Finds } from './book.ts';
import { openOf } from './rows.ts';
import { clockAt, plusDays } from './words.ts';

const DAY = 86_400_000;
/** No file contents, no private talks and no guessing from short names. */
export function documents(t: Reader, space: string, topic: string): string[] {
  const words = topic
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 5);
  if (!words.length) return [];
  return t
    .prepare(
      'SELECT name FROM doc_files WHERE space=? AND thread_id IS NULL ORDER BY created_at DESC LIMIT 100',
    )
    .all([space])
    .map((x) => String(x['name']))
    .filter((n) => words.some((w) => n.toLowerCase().includes(w)))
    .slice(0, 3)
    .map((n) => 'Related document: ' + n);
}

export function legLine(x: Segment): string {
  return [nameOf(x), x.start?.local, x.start?.timeZone, x.startPlace].filter(Boolean).join(' · ');
}

/** A short sheet before a journey or a promised date. No hold, draft or other act is needed to read it. */
export function ahead(t: Tx, finds: Finds, now: number, zone: string): void {
  const today = dayOf(now, zone).name;
  for (const space of SPACES) {
    const kept = new Set<string>();
    const old = openOf(t, space, 'prepare');
    const offer = (record: string, title: string, clock: number, lines: string[], sources: string[]) => {
      if (clock <= now || clock > now + 2 * DAY) return;
      const key = record + '/' + String(clock);
      kept.add(key);
      const sheet = [...lines.filter(Boolean), ...documents(t, space, title)]
        .map((x) => x.slice(0, 300))
        .slice(0, 12);
      if (!sheet.length) return;
      const details = {
        title: ('Prepare for ' + title).slice(0, 200),
        why: sheet.join(' · ').slice(0, 400),
        clock,
        endsAt: clock,
        fields: { record: key, lines: sheet },
      };
      const there = old.find((x) => x.fields.record === key);
      if (there)
        finds.renew(t, there, {
          ...details,
          labels: { private: true, spaces: [space], untrusted: true, privateSources: sources },
        });
      else
        finds.offer(t, {
          ...details,
          kind: 'prepare',
          space,
          key,
          alike: record,
          showsAt: now,
          from: [],
          labels: { private: true, spaces: [space], untrusted: true, privateSources: sources },
        });
    };
    const trips = liveRows(t, { space, slug: TRIPS });
    for (const row of trips) {
      const s = segmentOf(row);
      if (s.status === 'cancelled' || !s.start) continue;
      const rest = trips
        .map(segmentOf)
        .filter(
          (x) =>
            s.trip !== '' &&
            x.trip === s.trip &&
            x.id !== s.id &&
            x.status !== 'cancelled' &&
            x.start !== null,
        );
      offer(
        s.id,
        nameOf(s) || s.kind,
        momentOf(s.start),
        [
          [s.start.local.replace('T', ' '), s.start.timeZone, s.startPlace, s.endPlace]
            .filter(Boolean)
            .join(' · '),
          s.reference ? 'Booking: ' + s.reference : '',
          s.hours,
          ...rest.map(legLine),
        ],
        trips
          .filter((x) => x.id === row.id || rest.some((r) => r.id === x.id))
          .flatMap((x) => x.labels.privateSources),
      );
    }
    for (const row of liveRows(t, { space, slug: PIPELINE })) {
      const due = textOf(row.data['next_step_due']);
      if (![today, plusDays(today, 1)].includes(due) || row.data['stage'] === 'passed') continue;
      offer(
        row.id,
        textOf(row.data['next_step']) || 'the next step',
        clockAt(plusDays(due, 1), 0, zone),
        ['Due ' + due, textOf(row.data['firm']), textOf(row.data['contact'])],
        row.labels.privateSources,
      );
    }
    for (const f of openOf(t, space, 'promise')) {
      if (f.clock === null) continue;
      const related = openOf(t, space, 'waits_for_you').filter(
        (x) => x.fields.handle && x.fields.handle === f.fields.handle,
      );
      offer(
        f.id,
        f.title,
        f.clock,
        [f.why, ...related.map((x) => x.title)],
        [...f.labels.privateSources, ...related.flatMap((x) => x.labels.privateSources)],
      );
    }
    for (const f of old) if (f.fields.record && !kept.has(f.fields.record)) finds.drop(t, f);
  }
}
