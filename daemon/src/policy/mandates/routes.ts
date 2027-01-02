import type {
  Json,
  Labels,
  MandateChangeAnswer,
  MandateConfirmRequest,
  MandateOffer,
  MandatePendingRequest,
  MandateShrinkRequest,
  MandatesAnswer,
  Operation,
} from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import { Visibility, hidden } from '../../gateway/private.ts';
import { ownerActed } from '../../gateway/owner-act.ts';
import { type RouteInput, mount } from '../../routes.ts';
import type { Tx } from '../../store/index.ts';
import { omit } from '../case.ts';
import { requireHost } from '../keys.ts';
import { isShownTo } from './audience.ts';
import type { StoredMandates } from './index.ts';

/** The owner's own wish, from no thread. */
const OWN_WISH: Labels = { spaces: [], private: false, untrusted: false, privateSources: [] };

const ok = <R>(response: R): { status: number; response: R } => ({ status: 200, response });

/** The routes of the mandates (rules 18 to 21 and 29). The gateway has checked who asks, and each signature's form. */
export function mountMandates(o: {
  mandates: StoredMandates;
  now: () => number;
  confirmed: () => Promise<void> | void;
}): void {
  const { mandates } = o;
  const requireShown = (t: Tx, mandateId: string | undefined, deviceId: string): void => {
    if (!mandates.isShown(t, { mandateId }, deviceId)) hidden('mandate');
  };

  mount<RouteInput, MandatesAnswer>('GET /mandates', {
    handle(t, _, c) {
      const seen = new Visibility(t, c.deviceId);
      const waiting = mandates
        .waiting(t)
        .filter(({ runId }) => runId === undefined || seen.shows('runId', runId))
        .filter(({ id }) => mandates.isShown(t, { pendingId: id }, c.deviceId));
      const shown = mandates.view(t, undefined, (whose) => isShownTo(whose, c.deviceId));
      return ok({ mandates: shown, waiting: waiting.map((d) => d.offer) });
    },
  });

  mount<RouteInput<MandatePendingRequest>, MandateOffer>('POST /mandates/pending', {
    prepare: ({ body: { draft } }) => mandates.readGroups(draft),
    handle(t, { body: { draft } }, c) {
      // What a device is not told of, it cannot edit either.
      if (!mandates.isShown(t, { pendingId: draft.pendingId }, c.deviceId)) hidden('sheet');
      requireShown(t, draft.mandateId, c.deviceId);
      return ok(mandates.stage(t, draft, { labels: OWN_WISH, deviceId: c.deviceId }));
    },
  });

  mount<RouteInput<MandateConfirmRequest>, Json>('POST /mandates/confirm', {
    handle(t, { body: { selections } }, c) {
      if (selections.length === 0) throw new XinuError('needs_approval', 'this needs a signed sheet');
      if (!selections.every(({ pendingId }) => mandates.isShown(t, { pendingId }, c.deviceId)))
        hidden('sheet');
      requireHost(t);
      ownerActed(t, c.deviceId, o.now());
      mandates.mustBeAlone(t, selections);
      // One transaction: the sheets of a card are signed under one gesture, all of them or none.
      const changed = selections.map((s) => mandates.commit(t, s, c.deviceId));
      return ok({ mandates: changed.map((m) => ({ ...m })) });
    },
    after: () => o.confirmed(),
  });

  mount<RouteInput<MandateShrinkRequest>, MandateChangeAnswer>('POST /mandates/{id}/shrink', {
    handle(t, { params, body }, c) {
      requireShown(t, params['id'], c.deviceId);
      ownerActed(t, c.deviceId, o.now());
      return ok(mandates.shrink(t, params['id'] ?? '', omit(body, 'clientOpId'), c.deviceId));
    },
    after: () => o.confirmed(),
  });

  mount<RouteInput<Operation>, MandateChangeAnswer>('POST /mandates/{id}/stop', {
    handle(t, { params }, c) {
      requireShown(t, params['id'], c.deviceId);
      ownerActed(t, c.deviceId, o.now());
      return ok(mandates.stop(t, params['id'] ?? '', c.deviceId));
    },
    after: () => o.confirmed(),
  });
}
