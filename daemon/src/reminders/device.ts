import type { DayBoundary, DayOrders, DayReport } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { registerTodayPart } from '../attention/today-parts.ts';
import { XinuError } from '../errors.ts';
import type { Finds } from '../finders/book.ts';
import { isNoticing } from '../finders/noticing.ts';
import { appleMaps, unknownTravel } from '../finders/travel.ts';
import { writeMeta } from '../gateway/meta.ts';
import { firingIdOf } from '../scheduler/reminder-job.ts';
import { Visibility } from '../gateway/private.ts';
import type { Host } from '../host.ts';
import { registerFacts, registerStoreAccess } from '../policy/index.ts';
import { type RouteInput, mount } from '../routes.ts';
import { automationsWhere, readStored } from '../scheduler/rows.ts';
import type { Tx } from '../store/index.ts';
import { registerLinks } from '../web/address-record.ts';
import { DAY_LINK, appleRows, appleTool, syncLists } from './apple.ts';

function boundaries(
  t: Tx,
  h: Host,
  device: string,
  { crossed = [], delivered = [] }: DayReport,
): DayBoundary[] {
  const r = h.optional('reminders');
  const seen = new Visibility(t, device);
  if (!r || !DAY_LINK.regions) return [];
  const chosen = t
    .prepare(
      "SELECT id FROM devices WHERE kind='phone' AND state='enrolled' AND is_owners=1 ORDER BY created_at,id LIMIT 1",
    )
    .get([]);
  if (chosen?.['id'] !== device) return [];
  const out: DayBoundary[] = [];
  for (const s of automationsWhere(t, "enabled=1 AND holds='[]' AND substr(slug,1,2)='r-'")) {
    if (![s.threadId, s.originThread].every((x) => !x || seen.thread(x))) continue;
    const wait = r.watch(t, s)?.wait;
    if (!wait || !('place' in wait) || !s.nextDueAt || s.nextDueAt <= h.clock.now()) continue;
    const key = sha256Hex(JSON.stringify([s.ownId, s.version, device]));
    if (crossed.includes(key)) {
      r.reached(t, s);
      // A boundary can fire without the local notice succeeding. Keep the push unless the phone confirms both.
      if (!delivered.includes(key)) continue;
      const next = readStored(t, s);
      if (next.nextKey) writeMeta(t, `place_rang:${firingIdOf(next, next.nextKey)}`, device, h.clock.now());
      t.prepare("DELETE FROM meta WHERE key GLOB 'place_rang:*' AND created_at<?").run([
        h.clock.now() - 2 * 86400000,
      ]);
    } else out.push({ key, place: wait.place, entering: wait.on === 'arrive', until: s.nextDueAt });
  }
  return out.slice(0, 10);
}

export function wireDay(h: Host, finds: Finds): void {
  const maps = appleMaps(finds);
  h.provide('maps', maps);
  registerTodayPart('apple.lists', 'due', appleRows);
  registerTodayPart('maps.unknown', 'coming', (r, space, now) =>
    isNoticing(h.store) ? unknownTravel(r, space, now) : [],
  );
  if (DAY_LINK.lists) {
    h.extend('toolRegistry', (r) => r.register(appleTool(() => h.store)));
    registerFacts('reminders', '*', []);
    registerLinks('reminders', () => [], { opens: false });
    registerStoreAccess('reminders', (target) =>
      Promise.resolve({
        ref: typeof target['listName'] === 'string' ? target['listName'] : '',
        version: sha256Hex(JSON.stringify(target)),
        access: 'unknown',
      }),
    );
  }
  mount<RouteInput<DayReport>, DayOrders>('POST /today/device', {
    async prepare({ body }) {
      // Ports exist as soon as they are wired. A phone may reconnect before the scheduler has begun work.
      if (DAY_LINK.regions && body.crossed?.length && (await h.need('scheduler')) !== 'ready')
        throw new XinuError('conflict', 'The scheduler is starting. Try again shortly.');
    },
    handle(t, { body }, c) {
      const device = c.deviceId;
      const kind = t
        .prepare("SELECT kind FROM devices WHERE id=? AND state='enrolled' AND is_owners=1")
        .get([device])?.['kind'];
      if (kind !== 'mac' && kind !== 'phone')
        throw new XinuError('not_found', 'Use your paired phone or Mac.');
      const now = h.clock.now();
      const edits = kind === 'mac' ? syncLists(t, device, body, now) : [];
      const drives =
        kind === 'mac' && DAY_LINK.maps && body.maps === true && isNoticing(h.store)
          ? maps.eta(t, now, body.times ?? [], device + ':' + (body.origin ?? ''))
          : [];
      const regions = kind === 'phone' ? boundaries(t, h, device, body) : [];
      return { status: 200, response: { edits, drives, boundaries: regions } };
    },
  });
}
