import type {
  RecordHistoryAnswer,
  RecordHistoryQuery,
  RecordUndoRequest,
  RecordWritten,
  TrackerEditRequest,
  TrackerPage,
  TrackerQuery,
  TrackersAnswer,
  TrackersQuery,
  TripGaps,
} from '@xinu/proto';
import type { Proposals } from '../bots/proposals.ts';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import { type RouteInput, mount } from '../routes.ts';
import type { Tx } from '../store/index.ts';
import { NONE } from '../tools/labels.ts';
import { historyOf, inWordsOf } from './history.ts';
import { TRIPS } from './domains.ts';
import { gapsAmong } from './gaps.ts';
import { decideFigure } from './metric-review.ts';
import { query, viewIn } from './query.ts';
import { collectionsIn, countRows, findCollection } from './rows.ts';
import { ofTrip, segmentOf } from './segments.ts';
import type { RecordStore } from './store.ts';
import type { Collection, Evidence, RowOf, Values } from './types.ts';
import type { Undo } from './undo.ts';
import { folded } from './values.ts';

const PAGE = 100;
const ok = <R>(response: R): { status: number; response: R } => ({ status: 200, response });

/** The trackers for the apps. Every change here is made by a hand on a device of the owner. */
export function mountTrackers(o: {
  store: () => RecordStore;
  undo: () => Undo;
  clock: Clock;
  proposals: () => Proposals;
}): void {
  const at = (t: Tx, { params }: RouteInput<unknown, unknown>): Collection => {
    const c = findCollection(t, params['space'] ?? '', params['slug'] ?? '');
    if (c === null) throw new XinuError('not_found', 'there is no such tracker');
    return c;
  };

  mount<RouteInput<unknown, TrackersQuery>, TrackersAnswer>('GET /trackers', {
    handle: (t, { query: q }) =>
      ok({
        trackers: collectionsIn(t, q.space).flatMap((c) => {
          const rows = countRows(t, c);
          // One without a row is not there yet (rule 44).
          if (rows === 0) return [];
          const last = t
            .prepare('SELECT max(updated_at) AS at FROM records WHERE space = ? AND collection = ?')
            .get([c.space, c.slug]);
          return [
            {
              space: c.space,
              slug: c.slug,
              rows,
              private: c.schema.private,
              writers: c.schema.writers,
              updatedAt: Number(last?.['at']),
            },
          ];
        }),
      }),
  });

  mount<RouteInput<unknown, TrackerQuery>, TrackerPage>('GET /trackers/{space}/{slug}', {
    handle(t, q) {
      const c = at(t, q);
      const view = viewIn(c, q.query.view, o.clock.now());
      const found = query(t, c, {
        ...{ where: view?.where ?? [], sort: view?.sort ?? [], limit: PAGE, includeDraft: true },
        ...(q.query.after === undefined ? {} : { after: q.query.after }),
      });
      const { fields, key, writers, views } = c.schema;
      return ok({
        ...{ space: c.space, slug: c.slug, key, writers, private: c.schema.private },
        ...{ protected: c.schema.protected, ownerOnly: c.schema.owner_only },
        fields: fields.map(({ name, type, options }) => ({
          ...{ name, type },
          ...(options === undefined ? {} : { options }),
        })),
        views: views.map((v) => v.name),
        columns: view?.columns ?? fields.map((f) => f.name),
        rows: found.rows.map(({ id, rev, data, origin, updatedAt }) => ({
          ...{ id, rev, data, origin, updatedAt, shown: inWordsOf(data) },
        })),
        total: found.total,
        ...(found.next === undefined ? {} : { next: found.next }),
        ...(c.slug === TRIPS && view === null && q.query.after === undefined
          ? { gaps: gapsIn(found.every()) }
          : {}),
      });
    },
  });

  mount<RouteInput<TrackerEditRequest>, RecordWritten>('POST /trackers/{space}/{slug}/records', {
    handle(t, q, device) {
      const c = at(t, q);
      const { op } = q.body;
      const { deviceId } = device;
      // By hand, so the device is where it is from. The words of the row are nobody else's.
      const owner: Evidence = { kind: 'owner', ref: deviceId, digest: '', observedAt: o.clock.now() };
      if (op.type === 'metric') return ok(decideFigure(t, o.proposals(), o.store(), c, op, device, owner));
      const evidence: Evidence[] = [owner];
      const by = { origin: 'owner', labels: NONE, evidence, deviceId } as const;
      const direct = { directEdit: true };
      if (op.type === 'remove')
        return ok(o.store().remove(t, c, { ...by, recordId: op.recordId, rev: op.rev }, direct));
      if (op.recordId !== undefined && op.rev === undefined)
        throw new XinuError('invalid_argument', 'a change says which row it has seen', { field: 'rev' });
      const { record } = o.store().write(
        t,
        {
          ...{ ...by, space: c.space, collection: c.slug, values: op.values },
          key: op.recordId === undefined ? keyIn(c, op.values) : {},
          ...(op.recordId === undefined ? {} : { recordId: op.recordId }),
          ...(op.rev === undefined ? {} : { rev: op.rev }),
        },
        direct,
      );
      return ok(record);
    },
  });

  mount<RouteInput<RecordUndoRequest>, RecordWritten>('POST /records/{id}/undo', {
    handle(t, { params, body }, { deviceId }) {
      const at = { id: params['id'] ?? '', rev: body.rev, deviceId };
      return ok(body.all === true ? o.undo().together(t, at) : o.undo().record(t, at));
    },
  });

  mount<RouteInput<unknown, RecordHistoryQuery>, RecordHistoryAnswer>('GET /records/{id}/history', {
    handle: (t, { params, query: { after } }, { deviceId }) =>
      ok(historyOf(t, params['id'] ?? '', { deviceId, ...(after === undefined ? {} : { after }) })),
  });
}

/** By the rules and in the words of the card. Parts without a trip are no journey, so nothing is missing between them. */
function gapsIn(rows: readonly RowOf[]): TripGaps[] {
  const parts = rows.map(segmentOf);
  const names = new Set(parts.map((s) => folded(s.trip)).filter(Boolean));
  return [...names].flatMap((name) => {
    const all = ofTrip(name, parts);
    const gaps = gapsAmong(all, parts).map(({ date, problem }) => ({ date, problem }));
    return gaps.length === 0 ? [] : [{ trip: all[0]?.trip ?? name, gaps }];
  });
}

const keyIn = (c: Collection, values: Values): Values =>
  Object.fromEntries(Object.entries(values).filter(([k]) => c.schema.key.includes(k)));
