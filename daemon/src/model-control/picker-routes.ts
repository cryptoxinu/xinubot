import type {
  Json,
  ModelAgentRequest,
  ModelAllowRequest,
  ModelAutomaticRequest,
  ModelDoorRequest,
  ModelPickerQuery,
  ModelSignInRequest,
} from '@xinu/proto';
import { withDeadline } from '../clock.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { isApp } from '../gateway/permissions.ts';
import type { Logger } from '../log.ts';
import type { PolicyChanges } from '../policy/changes.ts';
import { type RouteInput, mount } from '../routes.ts';
import type { Store, Tx } from '../store/index.ts';
import { botAgent } from './agents.ts';
import { allowItems } from './allow.ts';
import type { Changes } from './changes.ts';
import { type Checks, placeOf } from './check.ts';
import { type PickerParts, automaticOf, pickerOf, setBounds } from './picker.ts';
import { HOME_SPACE, ok, whereOf } from './routes.ts';
import type { Looked, SignIns } from './sign-ins.ts';

export interface PickerRouteParts extends PickerParts {
  checks: Checks;
  changes: Changes;
  signIns: SignIns;
  store: () => Store;
  log: () => Logger;
  policy: () => Pick<PolicyChanges, 'stage'>;
  /** Comes back when the programs of the plans have been looked at, so that each says how it is and not that it is gone. */
  plansKnown: () => Promise<void>;
  /** What waits for a model looks again, as another account may answer now. */
  modelsBack: (t: Tx) => void;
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

  mount<RouteInput<ModelAgentRequest>, Json>('POST /models/agent', {
    // Whether a plan can be used here is known only when its program has been looked at.
    prepare: p.plansKnown,
    handle(t, { body: { bot, only, elsewhere, efficient } }, c) {
      const { id } = placeOf(t, p.checks, { scope: 'bot', id: bot, role: 'talk' }, c.deviceId);
      // The key of a command line is a file, so it opens nothing that could cost more (R-264).
      const isPlan = (profile: string): boolean =>
        p
          .control()
          .profiles()
          .some((x) => x.profile === profile && x.kind === 'plan_login');
      const opens = only === null || elsewhere === true || (only !== undefined && !isPlan(only.profile));
      if (opens && !isApp(c.kind))
        throw new XinuError('policy_blocked', 'only a plan can be chosen here; all else is set in the app');
      const made = p.changes.setRouting(t, id, { only, elsewhere, efficient }, { deviceId: c.deviceId });
      return ok({ agent: botAgent(t, p, id), ...made });
    },
  });

  mount<RouteInput<ModelAutomaticRequest>, Json>('POST /models/automatic', {
    handle(t, { body }, c) {
      setBounds(t, p, body, c.deviceId);
      if (body.switching === 'automatic' || body.firstAccount !== undefined) p.modelsBack(t);
      return ok(automaticOf(t, p, { space: HOME_SPACE }, isAutomatic(t)));
    },
  });

  mount<RouteInput<ModelAllowRequest>, Json>('POST /models/allow', {
    handle(t, { body: q }, c) {
      const items = allowItems(t, p.facts(), q, p.clock.now(), signIns.paidAt(t, q.profile, c.deviceId));
      return ok(items.length === 0 ? {} : { pendingId: p.policy().stage(t, items, c.deviceId).pendingId });
    },
  });

  mount<RouteInput, Json>('GET /models/doors', {
    async prepare(): Promise<Looked> {
      await p.plansKnown();
      await p.control().refreshProxyUsage?.();
      return signIns.look(read(signIns.waiting));
    },
    handle: (t, _, c, looked) =>
      ok({
        ...{ signIns: signIns.list(t, c.deviceId, looked as Looked), doors: signIns.doors(t) },
        accounts: signIns.accounts(t),
      }),
  });

  // What is kept with the operation is the id alone: a code for signing in is nothing to keep.
  type Kept = { id: string };
  mount<RouteInput<ModelDoorRequest>, Kept>('POST /models/doors/{id}', {
    prepare: p.plansKnown,
    handle: (t, { params, body }, c) => ({
      status: 200,
      // A key and an address are handed over in an app. A command line opens the way to a plan alone (R-579).
      response: {
        id: signIns.open(t, params['id'] ?? '', body, { plansOnly: !isApp(c.kind), by: c.deviceId }),
      },
    }),
    async after({ id }) {
      if (read((r) => signIns.waitsForKey(r, id))) return;
      await signIns.look([id]);
    },
    present: (t, { id }, c) => ({ signIn: signIns.view(t, id, c.deviceId) }) as unknown as Json,
  });

  mount<RouteInput<ModelSignInRequest>, Kept>('POST /models/sign-ins/{id}', {
    async prepare({ params, body }, c) {
      const { act } = body;
      const id = params['id'] ?? '';
      await p.plansKnown();
      const work = signIns.act(p.store(), id, body, c.deviceId);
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
    handle(t, { params }, c) {
      signIns.remove(t, params['id'] ?? '', c.deviceId);
      return ok({});
    },
  });
}
