import type {
  KeptViewAnswer,
  KeptViewsAnswer,
  Operation,
  ViewBringBackRequest,
  ViewKeepRequest,
  ViewMovedAnswer,
  ViewPlacesRequest,
  ViewRevisionsAnswer,
  ViewsQuery,
} from '@xinu/proto';
import { Visibility, hidden } from '../gateway/private.ts';
import { type RouteInput, mount } from '../routes.ts';
import { type KeptViews, revisionsOf } from './keep.ts';
import { visible } from './routes.ts';

/** What the owner does with the views of a bot that they keep (contracts, section 13.20). The device key is enough. */

const ok = <R>(response: R): { status: number; response: R } => ({ status: 200, response });
const idOf = ({ params }: RouteInput): string => params['id'] ?? '';

export function mountKept(kept: () => KeptViews): void {
  mount<RouteInput<unknown, ViewsQuery>, KeptViewsAnswer>('GET /views', {
    handle(t, { query }, c) {
      const sees = new Visibility(t, c.deviceId);
      return ok({
        views: kept()
          .list(t, {
            ...(query.bot === undefined ? {} : { bot: query.bot }),
            removed: query.removed === 'true',
          })
          .filter((v) => sees.thread(v.threadId)),
      });
    },
  });

  mount<RouteInput, ViewRevisionsAnswer>('GET /views/{id}/revs', {
    handle(t, q, c) {
      const view = visible(t, idOf(q), c);
      return ok({ rev: view.rev, revisions: revisionsOf(t, view.id) });
    },
  });

  mount<RouteInput<ViewKeepRequest>, KeptViewAnswer>('POST /views/{id}/keep', {
    handle: (t, q, c) => ok({ view: kept().keep(t, visible(t, idOf(q), c), q.body.name) }),
  });

  mount<RouteInput<ViewPlacesRequest>, KeptViewAnswer>('POST /views/{id}/places', {
    handle(t, q, c) {
      const { pin, home, widget } = q.body;
      const said = Object.entries({ pin, home, widget }).filter(([, on]) => on !== undefined);
      return ok({
        view: kept().place(t, visible(t, idOf(q), c), Object.fromEntries(said)),
      });
    },
  });

  mount<RouteInput<ViewBringBackRequest>, ViewMovedAnswer>('POST /views/{id}/bring-back', {
    handle: (t, q, c) => ok({ rev: kept().bringBack(t, visible(t, idOf(q), c), q.body.rev) }),
  });

  mount<RouteInput<Operation>, ViewMovedAnswer>('POST /views/{id}/simpler', {
    handle: (t, q, c) => ok({ rev: kept().simpler(t, visible(t, idOf(q), c)) }),
  });

  mount<RouteInput<Operation>, KeptViewAnswer>('DELETE /views/{id}', {
    handle: (t, q, c) => ok({ view: kept().remove(t, visible(t, idOf(q), c)) }),
  });

  mount<RouteInput<Operation>, KeptViewAnswer>('POST /views/{id}/restore', {
    handle(t, q, c) {
      const was = kept().removed(t, idOf(q));
      if (was === null || !new Visibility(t, c.deviceId).thread(was.threadId)) return hidden('view');
      return ok({ view: kept().restore(t, was.id) });
    },
  });
}
