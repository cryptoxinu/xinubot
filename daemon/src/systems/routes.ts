import type {
  Operation,
  SystemAnswer,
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
import { runView, viewOf } from './health.ts';
import { type Stored, type SystemId, findSystem, runsWhere, systemsWhere } from './rows.ts';
import type { By, Systems } from './systems.ts';

const MOST_SHOWN = 500;
const MOST_RUNS = 100;
const ok = <R>(response: R): { status: number; response: R } => ({ status: 200, response });

interface RouteParts {
  systems: Systems;
  /** Starts a step now, once for this key, and says how it was taken. */
  start: (t: Tx, id: SystemId, step: string, key: string) => string;
  pulse: () => void;
}

/** What the owner sees and does in an app. None of it gives a system more than was signed, so the device is enough. */
export function mountSystems({ systems, start, pulse }: RouteParts): void {
  const after = (): void => pulse();
  /** One that was made in a chat of another device is nobody else's to see. */
  const isShown = (seen: Visibility, s: Stored): boolean => s.threadId === null || seen.thread(s.threadId);
  function named(r: Reader, params: RouteInput['params'], c: CallContext): Stored {
    const s = findSystem(r, { bot: params['bot'] ?? '', slug: params['slug'] ?? '' });
    return s === null || !isShown(new Visibility(r, c.deviceId), s) ? hidden('system') : s;
  }
  function shown(r: Reader, id: SystemId): SystemView {
    const s = findSystem(r, id);
    const v = s === null ? null : viewOf(systems.p, r, s);
    if (v === null) throw new XinuError('not_found', 'no such system');
    return v;
  }

  mount<RouteInput, SystemsAnswer>('GET /systems', {
    handle(t, _, c) {
      const seen = new Visibility(t, c.deviceId);
      const all = systemsWhere(t).filter((s) => isShown(seen, s));
      return ok({ systems: all.flatMap((s) => viewOf(systems.p, t, s) ?? []).slice(0, MOST_SHOWN) });
    },
  });
  mount<RouteInput, SystemAnswer>('GET /systems/{bot}/{slug}', {
    handle(t, { params }, c) {
      const s = named(t, params, c);
      const runs = runsWhere(t, 'bot = ? AND slug = ?', [s.bot, s.slug], MOST_RUNS).map(runView);
      return ok({ system: shown(t, s), runs });
    },
  });
  mount<RouteInput<SystemStateRequest>, SystemStateAnswer>('POST /systems/{bot}/{slug}/state', {
    handle(t, { params, body }, c) {
      const s = named(t, params, c);
      const by: By = { by: 'owner', deviceId: c.deviceId };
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
      return ok({ system: shown(t, s) });
    },
    after,
  });
  mount<RouteInput<Operation>, SystemStepAnswer>('POST /systems/{bot}/{slug}/steps/{step}/run', {
    handle(t, { params, body }, c) {
      const s = named(t, params, c);
      return ok({ fired: start(t, s, params['step'] ?? '', `n:${body.clientOpId}`) });
    },
    after,
  });
}
