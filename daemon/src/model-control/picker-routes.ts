import type {
  Json,
  ModelAllowRequest,
  ModelAutomaticRequest,
  ModelDoorRequest,
  ModelPickerQuery,
  ModelSignInRequest,
} from '@xinu/proto';
import { withDeadline } from '../clock.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { PolicyChanges } from '../policy/changes.ts';
import { type RouteInput, mount } from '../routes.ts';
import type { Store } from '../store/index.ts';
import { allowItems } from './allow.ts';
import { type Checks, placeOf } from './check.ts';
import { type PickerParts, automaticOf, pickerOf, setBounds } from './picker.ts';
import { HOME_SPACE, ok, whereOf } from './routes.ts';
import type { Looked, SignIns } from './sign-ins.ts';

export interface PickerRouteParts extends PickerParts {
  checks: Checks;
  signIns: SignIns;
  store: () => Store;
  log: () => Logger;
  policy: () => Pick<PolicyChanges, 'stage'>;
}

/** So long the program of a plan may take before the page shows how far it is. It goes on behind that. */
const ACT_MS = 5_000;

/** The picker, the bounds of Automatic, and the sign-ins (R-563). */
export function mountPickerRoutes(p: PickerRouteParts): void {
  const { signIns } = p;
  const read = <T>(fn: (r: Reader) => T): T => p.store().readTx(fn);
  const isAutomatic = (r: Reader): boolean =>
    p.resolver.resolve(r, 'talk', { space: HOME_SPACE }).mode === 'automatic';

  mount<RouteInput<unknown, ModelPickerQuery>, Json>('GET /models/picker', {
    handle(t, { query: q }, c) {
      const place = placeOf(t, p.checks, { ...q, role: 'talk' }, c.deviceId);
      return ok(pickerOf(t, p, whereOf(t, p.checks.roster(), place, q.space)));
    },
  });

  mount<RouteInput<ModelAutomaticRequest>, Json>('POST /models/automatic', {
    handle(t, { body: { clientOpId: _, ...change } }) {
      setBounds(t, p, change);
      return ok(automaticOf(t, p, { space: HOME_SPACE }, isAutomatic(t)));
    },
  });

  mount<RouteInput<ModelAllowRequest>, Json>('POST /models/allow', {
    handle(t, { body: q }, c) {
      const items = allowItems(t, p.facts(), q);
      return ok(items.length === 0 ? {} : { pendingId: p.policy().stage(t, items, c.deviceId).pendingId });
    },
  });

  mount<RouteInput, Json>('GET /models/doors', {
    prepare: (): Promise<Looked> => signIns.look(read(signIns.waiting)),
    handle: (t, _, c, looked) =>
      ok({ signIns: signIns.list(t, c.deviceId, looked as Looked), doors: signIns.doors() }),
  });

  // What is kept with the operation is the id alone: a code for signing in is nothing to keep.
  type Kept = { id: string };
  mount<RouteInput<ModelDoorRequest>, Kept>('POST /models/doors/{id}', {
    handle: (t, { params, body }) => ({
      status: 200,
      response: { id: signIns.open(t, params['id'] ?? '', body) },
    }),
    async after({ id }) {
      if (read((r) => signIns.waiting(r).includes(id))) return;
      await signIns.look([id]);
    },
    present: (t, { id }, c) => ({ signIn: signIns.view(t, id, c.deviceId) }) as unknown as Json,
  });

  mount<RouteInput<ModelSignInRequest>, Kept>('POST /models/sign-ins/{id}', {
    async prepare({ params, body: { act } }) {
      const id = params['id'] ?? '';
      const work = signIns.act(read, id, act);
      work.catch((e: unknown) => p.log().error('models.sign_in', e, { account: id, act }));
      try {
        await withDeadline(p.clock, ACT_MS, work, () => new XinuError('timeout', 'it goes on'));
      } catch (e) {
        if (!(e instanceof XinuError && e.code === 'timeout')) throw e;
      }
    },
    handle: (_, { params }) => ({ status: 200, response: { id: params['id'] ?? '' } }),
    present: (t, { id }, c) => ({ signIn: signIns.view(t, id, c.deviceId) }) as unknown as Json,
  });

  mount<RouteInput, Json>('DELETE /models/sign-ins/{id}', {
    prepare: ({ params }) => signIns.end(read, params['id'] ?? ''),
    handle(t, { params }) {
      signIns.remove(t, params['id'] ?? '');
      return ok({});
    },
  });
}
