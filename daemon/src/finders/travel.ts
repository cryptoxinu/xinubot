import type { DayDrive, DayTime, TodayRow } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { sourceRef } from '../connectors/shared/handles.ts';
import type { Reader } from '../engine/rows.ts';
import { clockTime, dayOf, ownerZone } from '../engine/zone.ts';
import type { Tx } from '../store/index.ts';
import type { Finds } from './book.ts';
import { openOf } from './rows.ts';
import { SPACES } from '../bots/names.ts';

const HOUR = 3_600_000;
interface Stop {
  id: string;
  title: string;
  place: string;
  start: number;
  end: number;
  account: string;
  space: string;
}
interface Leg {
  drive: DayDrive;
  stop: Stop;
  previous?: Stop;
}
export function journeys(stops: Stop[], now: number, zone: string, origin = ''): Leg[] {
  const legs: Leg[] = [];
  for (const space of SPACES) {
    const here = stops
      .filter(
        (x) => x.space === space && x.place.trim() && x.end > now - 2 * HOUR && x.start <= now + 48 * HOUR,
      )
      .sort((a, b) => a.start - b.start);
    for (const [i, stop] of here.entries()) {
      if (stop.start <= now) continue;
      const prev = here[i - 1];
      const previous =
        prev &&
        prev.end <= stop.start &&
        stop.start - prev.end < 2 * HOUR &&
        dayOf(prev.start, zone).name === dayOf(stop.start, zone).name
          ? prev
          : undefined;
      if (previous?.place === stop.place || stop.place.length > 300) continue;
      const key = sha256Hex(
        JSON.stringify([space, previous?.place ?? origin, stop.place, Math.floor(stop.start / HOUR)]),
      );
      const drive = { key, at: stop.start, to: stop.place, ...(previous ? { from: previous.place } : {}) };
      legs.push({ drive, stop, ...(previous ? { previous } : {}) });
    }
  }
  return legs;
}
function legsIn(r: Reader, now: number, origin = ''): Leg[] {
  const rows = r
    .prepare(
      `SELECT a.id,a.space,c.position FROM accounts a JOIN cursors c ON c.account_id=a.id
 WHERE a.state='ok' AND a.paused=0 AND c.stream='today.events'`,
    )
    .all([]);
  return journeys(
    rows.flatMap((row) =>
      (JSON.parse(String(row['position'])) as Stop[]).map((x) => ({
        ...x,
        account: String(row['id']),
        space: String(row['space']),
      })),
    ),
    now,
    ownerZone(r),
    origin,
  );
}
export function unknownTravel(r: Reader, space: string, now: number): TodayRow[] {
  const known = new Set(openOf(r, space, 'travel').flatMap((f) => f.fields.events ?? []));
  return legsIn(r, now)
    .filter(
      ({ stop, drive }) =>
        stop.space === space &&
        !known.has(stop.account + ':' + stop.id) &&
        !r.prepare('SELECT 1 FROM meta WHERE key=?').get(['eta:' + drive.key]),
    )
    .slice(0, 5)
    .map(({ stop, drive }) => ({
      id: 'eta:' + sha256Hex(drive.key + stop.id),
      kind: 'travel',
      title: stop.title.slice(0, 80),
      why: 'Travel time not known',
      at: stop.start,
      actions: [],
      more: [],
      private: true,
    }));
}

/** The one maps.eta port. Only the paired app resolves addresses. Its answer is minutes, never coordinates. */
export interface Maps {
  eta(t: Tx, now: number, answers: DayTime[], origin?: string): DayDrive[];
}
declare module '../host.ts' {
  interface PortMap {
    maps: Maps;
  }
}
export function appleMaps(finds: Finds): Maps {
  return {
    eta(t, now, answers, origin) {
      const zone = ownerZone(t);
      const legs = legsIn(t, now, origin);
      const need = new Map<string, DayDrive>();
      const keep = new Set<string>();
      for (const { drive, stop, previous } of legs) {
        const key = 'eta:' + drive.key;
        const answer = answers.find((x) => x.key === drive.key);
        if (answer)
          t.prepare('INSERT OR REPLACE INTO meta(key,value,created_at) VALUES(?,?,?)').run([
            key,
            String(answer.minutes),
            now,
          ]);
        const row = t.prepare('SELECT value FROM meta WHERE key=?').get([key]);
        if (!row) {
          need.set(drive.key, drive);
          continue;
        }
        const minutes = Number(row['value']);
        const leave = stop.start - minutes * 60000;
        const tight = previous && previous.end > leave;
        const event = stop.account + ':' + stop.id;
        const record = event + ':' + String(stop.start) + ':' + drive.key;
        keep.add(record);
        const title = ('Leave at ' + clockTime(leave, zone) + ' for ' + stop.title).slice(0, 200);
        const why =
          String(minutes) +
          ' min by car' +
          (previous ? ' from ' + previous.title : ' from your starting point') +
          (tight ? '. The previous event ends too late.' : '');
        const current = openOf(t, stop.space, 'travel').find((f) => f.fields.record === record);
        if (current) {
          finds.renew(t, current, {
            title,
            why: why.slice(0, 400),
            clock: leave,
            endsAt: stop.start,
            fields: current.fields,
          });
          continue;
        }
        finds.offer(t, {
          kind: 'travel',
          key: record,
          alike: event,
          space: stop.space,
          title,
          why: why.slice(0, 400),
          fields: { record, events: [event] },
          clock: leave,
          showsAt: now,
          endsAt: stop.start,
          accountId: stop.account,
          from: [{ kind: 'event', accountId: stop.account, label: stop.title }],
          labels: {
            private: true,
            untrusted: true,
            spaces: [stop.space],
            privateSources: [sourceRef(stop.account, stop.id)],
          },
        });
      }
      for (const space of SPACES)
        for (const f of openOf(t, space, 'travel')) if (!keep.has(f.fields.record ?? '')) finds.drop(t, f);
      t.prepare("DELETE FROM meta WHERE key LIKE 'eta:%' AND created_at<?").run([now - 48 * HOUR]);
      return [...need.values()].slice(0, 20);
    },
  };
}
