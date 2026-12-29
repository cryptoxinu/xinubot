import type {
  HealthDaysAnswer,
  HealthDaysQuery,
  HealthDaysReport,
  HealthState,
  Operation,
  SignedOperation,
} from '@xinu/proto';
import { ACTIVE_STATES } from '../engine/links.ts';
import { ownerZone } from '../engine/zone.ts';
import { XinuError } from '../errors.ts';
import { dayIn } from '../memory/dates.ts';
import type { Clock, EngineControl } from '../ports.ts';
import { type RouteInput, mount } from '../routes.ts';
import type { SqlDriver, Store } from '../store/index.ts';
import { HEALTH_RUN } from '../tools/labels.ts';
import { KEPT_DAYS, daysIn, takeDays } from './days.ts';
import { plus, stateOf, switchOff, switchOn } from './kinds.ts';
import { saidOf } from './said.ts';

const SHOWN_DAYS = 30;

interface Parts {
  store: () => Store;
  clock: Clock;
  engine: () => Pick<EngineControl, 'cancel'>;
}
const ok = (response: HealthState): { status: number; response: HealthState } => ({ status: 200, response });

/** The switch and the days (R-642). An answer of a route that writes is kept, so it holds the state and no number. */
export function mountHealthDays({ store, clock, engine }: Parts): void {
  mount<RouteInput<unknown, HealthDaysQuery>, HealthDaysAnswer>('GET /health-days', {
    handle(t, { query }) {
      const zone = ownerZone(t);
      const today = dayIn(clock.now(), zone);
      const to = query.to ?? today;
      const from = query.from ?? plus(to, 1 - SHOWN_DAYS);
      if (from > to || plus(from, KEPT_DAYS) <= to)
        throw new XinuError('invalid_argument', `at most ${KEPT_DAYS} days, from the first to the last`);
      const state = stateOf(t);
      const read = daysIn(t, { from, to });
      const said = state.kinds.map((kind) => ({ kind, text: saidOf(kind, read, { today, zone }) }));
      const days = read.map(({ kind, day, value }) => ({ kind, day, value }));
      return { status: 200, response: { state, from, to, days, said } };
    },
  });
  mount<RouteInput<HealthDaysReport>, HealthState>('POST /health-days', {
    handle(t, { body }, { deviceId, kind }) {
      if (kind !== 'phone') throw new XinuError('policy_blocked', 'only a phone reads Apple Health');
      return ok(takeDays(t, body, { deviceId, now: clock.now() }));
    },
  });
  mount<RouteInput<SignedOperation>, HealthState>('PUT /health-days/kinds', {
    handle(t, { body }, { signed }) {
      if (signed?.kind !== 'health_kinds')
        throw new XinuError('approval_mismatch', 'the signature is for something else');
      return ok(switchOn(t, body.authority, clock.now()));
    },
  });
  mount<RouteInput<Operation>, HealthState>('POST /health-days/off', {
    handle: (t) => ok(switchOff(t, clock.now())),
    // Nothing goes on with a number from before. Once each has ended there is nothing left to do.
    after() {
      for (const id of store().readTx(atWork)) engine().cancel(id, 'health_off');
    },
  });
}

const atWork = (r: Pick<SqlDriver, 'prepare'>): string[] =>
  r
    .prepare(`SELECT id FROM runs WHERE state IN (${ACTIVE_STATES}) AND ${HEALTH_RUN('id')}`)
    .all()
    .map((x) => String(x['id']));
