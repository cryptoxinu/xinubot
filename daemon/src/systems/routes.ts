import type {
  Operation,
  SystemAnswer,
  SystemPage,
  SystemPageRequest,
  SystemStateAnswer,
  SystemStateRequest,
  SystemStepAnswer,
  SystemView,
  SystemsAnswer,
} from '@xinu/proto';
import { XinuError } from '../errors.ts';
import { ownerActed } from '../gateway/owner-act.ts';
import { Visibility, hidden } from '../gateway/private.ts';
import type { CallContext } from '../ports.ts';
import { type RouteInput, mount } from '../routes.ts';
import type { Reader } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';
import { isHeard } from './audience.ts';
import { isObject } from '../views/form.ts';
import { rowOf } from '../views/routes.ts';
import { cleanState, controlsOf, stateFrom } from '../views/state.ts';
import { runView, viewOf } from './health.ts';
import { findPage } from './page-rows.ts';
import type { PageViews } from './page-views.ts';
import { type Stored, type SystemId, findSystem, runsWhere, systemsWhere } from './rows.ts';
import type { ShownPages } from './shown.ts';
import type { By, Systems } from './systems.ts';

const MOST_SHOWN = 500;
const MOST_RUNS = 100;
const ok = <R>(response: R): { status: number; response: R } => ({ status: 200, response });

interface RouteParts {
  systems: Systems;
  /** Starts a step now, once for this key, and says how it was taken. */
  start: (t: Tx, id: SystemId, step: string, key: string) => string;
  shown: ShownPages;
  views: PageViews;
}

/** What the owner sees and does in an app. None of it gives a system more than was signed, so the device is enough. */
export function mountSystems({ systems, start, shown: pages, views }: RouteParts): void {
  /** One that a chat of another device has made or changed is nobody else's to see. */
  const isShown = (r: Reader, s: Stored, c: CallContext): boolean => isHeard(r, { device: c.deviceId }, s);
  function named(r: Reader, params: RouteInput['params'], c: CallContext): Stored {
    const s = findSystem(r, { bot: params['bot'] ?? '', slug: params['slug'] ?? '' });
    return s === null || !isShown(r, s, c) ? hidden('system') : s;
  }
  const asView = (r: Reader, s: Stored, c: CallContext): SystemView | null =>
    viewOf(systems.p, r, s, (plans) => views.places(r, s, plans, new Visibility(r, c.deviceId)));
  function shown(r: Reader, id: SystemId, c: CallContext): SystemView {
    const s = findSystem(r, id);
    const v = s === null ? null : asView(r, s, c);
    if (v === null) throw new XinuError('not_found', 'no such system');
    return v;
  }

  mount<RouteInput, SystemsAnswer>('GET /systems', {
    handle(t, _, c) {
      const all = systemsWhere(t).filter((s) => isShown(t, s, c));
      return ok({ systems: all.flatMap((s) => asView(t, s, c) ?? []).slice(0, MOST_SHOWN) });
    },
  });
  mount<RouteInput, SystemAnswer>('GET /systems/{bot}/{slug}', {
    handle(t, { params }, c) {
      const s = named(t, params, c);
      const runs = runsWhere(t, 'bot = ? AND slug = ?', [s.bot, s.slug], MOST_RUNS).map(runView);
      return ok({ system: shown(t, s, c), runs });
    },
  });
  mount<RouteInput<SystemStateRequest>, SystemStateAnswer>('POST /systems/{bot}/{slug}/state', {
    handle(t, { params, body }, c) {
      const s = named(t, params, c);
      const by: By = { by: 'owner', deviceId: c.deviceId, evenSo: body.evenSo === true };
      ownerActed(t, c.deviceId, systems.p.clock.now());
      switch (body.state) {
        case 'pause':
          systems.halt(t, s, 'paused');
          break;
        case 'stop':
          systems.halt(t, s, 'stopped');
          break;
        case 'resume':
          systems.resume(t, s, by);
          break;
        case 'rollback':
          systems.rollBack(t, s, by);
          break;
        case 'remove':
          systems.remove(t, s, by);
          break;
        case 'restore':
          systems.restore(t, s, by);
          break;
      }
      return ok({ system: shown(t, s, c) });
    },
  });
  mount<RouteInput<Operation>, SystemStepAnswer>('POST /systems/{bot}/{slug}/steps/{step}/run', {
    handle(t, { params, body }, c) {
      const s = named(t, params, c);
      return ok({ fired: start(t, s, params['step'] ?? '', `n:${body.clientOpId}`) });
    },
  });
  mount<RouteInput, SystemPage>('GET /systems/{bot}/{slug}/pages/{page}', {
    handle: (t, { params }, c) => ok(pages.answer(t, named(t, params, c), params['page'] ?? '')),
  });
  mount<RouteInput<SystemPageRequest>, SystemStepAnswer>('POST /systems/{bot}/{slug}/pages/{page}/submit', {
    handle(t, { params, body }, c) {
      const s = named(t, params, c);
      const { form, digest, clientOpId, values = {} } = body;
      const page = params['page'] ?? '';
      if (!isObject(values))
        throw new XinuError('invalid_argument', '`values` names each control with its value');
      const view = findPage(t, s, digest, page)?.view;
      // Without the page of that version nobody can say what was typed. The answer says which one stands.
      const typed =
        view === undefined ? {} : controlsOf(view, cleanState(systems.p.redactor(), stateFrom(view, values)));
      const does = view?.actions?.find((a) => a.id === form)?.does.step;
      if (does !== undefined && body.step !== undefined && body.step !== does)
        throw new XinuError('invalid_argument', 'this form starts another step', { field: 'step' });
      const row = view === undefined ? undefined : rowOf(view, { action: form, row: body.row });
      const { bot, slug } = s;
      const fired = pages.submit(t, {
        ...{ bot, slug, page, form, digest, clientOpId, values: typed },
        ...(row === undefined ? {} : { row: row.row }),
      });
      ownerActed(t, c.deviceId, systems.p.clock.now());
      return { status: 202, response: { fired } };
    },
  });
}
