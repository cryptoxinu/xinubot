import type { Json } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import { type PlanDoor, planDoors } from '../models/plan-door.ts';
import type { AuditSink } from '../ports.ts';
import { type RouteInput, mount } from '../routes.ts';
import { ok } from './routes.ts';

const programOf = (door: PlanDoor): Record<string, Json> => {
  const { step, reason } = door.program();
  return { runtime: door.runtime, step, reason: reason ?? null };
};

type Asked = { program: Record<string, Json>; isNew: boolean };

/**
 * The programs of the vendors behind the plans, which the owner puts in place from an app or from the command line
 * (R-579). Each is fetched by its pinned digest alone. A sign-in goes through its door, as every other does.
 */
export function mountProgramRoutes(o: {
  plansKnown: () => Promise<void>;
  audit: () => AuditSink | null;
}): void {
  mount<RouteInput, Json>('GET /runtime/status', {
    prepare: o.plansKnown,
    handle: () =>
      ok({
        programs: planDoors
          .keys()
          .flatMap((k) => planDoors.get(k) ?? [])
          .map(programOf),
      }),
  });
  // It answers at once, and the owner follows it through the status (LN-15).
  mount<RouteInput, Json>('POST /runtime/install/{runtime}', {
    async prepare({ params }) {
      await o.plansKnown();
      const door = planDoors.keys().find((k) => k === params['runtime']);
      const it = door === undefined ? undefined : planDoors.get(door);
      if (it === undefined) throw new XinuError('not_found', 'there is no program of that name for a plan');
      const isNew = it.program().step !== 'ready';
      if (isNew) it.install();
      return { program: programOf(it), isNew } satisfies Asked;
    },
    handle(t, { params }, { deviceId }, prepared) {
      const { program, isNew } = prepared as Asked;
      // It is no operation with an id of its own, so nothing else keeps who asked for it.
      if (isNew)
        o.audit()?.append(t, { kind: 'sign_in', body: { program: params['runtime'] ?? '', deviceId } });
      return ok(program);
    },
  });
}
