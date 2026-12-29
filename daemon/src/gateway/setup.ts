import type { HealthComponent, ModelRef, SetupAnswer, SetupRow } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { Host } from '../host.ts';
import { ceilingOf, itemsInForce } from '../policy/signed-items.ts';
import { type RouteInput, mount } from '../routes.ts';
import type { SetupName, SetupRead } from './ports.ts';

const ORDER: SetupName[] = [
  ...(['host', 'pair', 'limits', 'model_key', 'ask'] as const),
  ...(['second_device', 'access', 'permissions', 'host_ready', 'backup', 'accounts', 'voices'] as const),
];
/** On the computer of another person (R-252): what only that person can see to is no row, and the recovery key is one. */
const HOSTED_ORDER: SetupName[] = [
  ...(['host', 'pair', 'recovery', 'limits', 'model_key', 'ask'] as const),
  ...(['second_device', 'access', 'accounts', 'voices'] as const),
];
type Read = Omit<SetupRow, 'name'>;
const DONE: Read = { state: 'done' };
const next = (reason: string): Read => ({ state: 'next', reason });
/** The way to a second device that can approve, for "Set up" and for Health. */
const ADD_ONE = 'Add a phone, or a Mac with Touch ID. If you lose one, the other still approves.';
const approvers = (h: Host): number => h.store.readTx((r) => h.optional('devices')?.approvers(r) ?? 0);
/** The line of Health for as long as fewer than two devices can approve (R-333). */
export function fewApprovers(h: Host): HealthComponent[] {
  const count = approvers(h);
  if (count > 1) return [];
  const title = count === 0 ? 'No device can approve' : 'Only one device can approve';
  return [{ component: 'second_device', title, state: 'off', detail: ADD_ONE }];
}
/** What can have moved a row. A signed change has no event; the device that signed it reads the rows again itself. */
const MOVES = new Set([
  'device.enrolled',
  'device.changed',
  'run.state',
  'health.changed',
  'installation.changed',
]);

/** The screen "Set up" (R-118). Every row is worked out from what is stored at each call; nothing is kept for it. */
export function setupRows(h: Host): () => SetupRow[] {
  const filled = new Map<SetupName, SetupRead>();
  const has = (sql: string): boolean => h.store.readTx((r) => r.prepare(sql).get() !== undefined);

  const own: Partial<Record<SetupName, SetupRead>> = {
    host() {
      const seen = h.optional('hostStatus')?.health();
      if (seen === null || seen === undefined)
        return next('Xinu Host on the Mac does not answer. Open it there.');
      const isWrong = seen.posture.some((p) => p.critical && p.state === 'fault');
      return isWrong ? next('Xinu Host on the Mac shows what is still missing.') : DONE;
    },
    pair: () =>
      has("SELECT 1 FROM devices WHERE state = 'enrolled' AND kind IN ('phone', 'mac') LIMIT 1")
        ? DONE
        : next('Pair a phone or a Mac.'),
    limits: () =>
      h.store.readTx((r) => ['day', 'month'].every((key) => ceilingOf(r, key) !== null))
        ? DONE
        : next('Say how much Xinu Bot may spend in a day and in a month.'),
    model_key: () => modelKey(h),
    ask() {
      if (
        has(`SELECT 1 FROM runs r WHERE r.source = 'owner' AND r.state = 'succeeded'
             AND EXISTS (SELECT 1 FROM messages m WHERE m.run_id = r.id AND m.role = 'bot') LIMIT 1`)
      )
        return DONE;
      const isReady = modelKey(h).state === 'done';
      return isReady
        ? next('Ask your first question.')
        : { state: 'later', reason: 'After a model can answer.' };
    },
    recovery: () =>
      h.store.readTx((r) => h.optional('installation')?.hasKey(r) === true)
        ? DONE
        : next('Without it there is no backup, and nobody can let you back in if you lose this device.'),
    // Without a second one the owner has to go to the Mac when the first is lost (R-333).
    second_device: () => (approvers(h) > 1 ? DONE : next(ADD_ONE)),
  };

  const read = (): SetupRow[] =>
    (h.optional('installation')?.hosted() === true ? HOSTED_ORDER : ORDER).map((name) => {
      const row = own[name] ?? filled.get(name);
      // A row that nobody fills yet: the screen says that it comes later.
      return { name, ...(row?.() ?? { state: 'later' as const }) };
    });

  h.provide('setupRows', {
    fill(row, fn) {
      if (own[row] !== undefined || filled.has(row))
        throw new XinuError('conflict', `the row ${row} of "Set up" is filled already`);
      filled.set(row, fn);
    },
  });
  mount<RouteInput, SetupAnswer>('GET /setup', {
    handle: () => ({ status: 200, response: { rows: read() } }),
  });
  return read;
}

/** Tells the screens when a row changed, from the commits of the others. Gives what ends it. */
export function watchSetup(h: Host, read: () => SetupRow[]): () => void {
  let last = JSON.stringify(read());
  return h.store.onCommit((events) => {
    if (!events.some((e) => MOVES.has(e.type) && !isOurs(e.payload))) return;
    const now = JSON.stringify(read());
    if (now === last) return;
    last = now;
    h.store.tx((t) => t.append({ type: 'health.changed', payload: { component: 'setup', state: 'ok' } }));
  });
}
const isOurs = (payload: unknown): boolean => (payload as { component?: unknown }).component === 'setup';

/** A key that nobody has said yet what it may be used for, such as one that was typed at the Mac. */
const KEY_THERE = `SELECT label FROM accounts WHERE kind = 'provider' AND state = 'ok' AND paused = 0
  AND json_extract(config, '$.provider.kind') IS NOT 'plan_login' ORDER BY created_at DESC, id DESC LIMIT 1`;

/**
 * Done when each space that the owner chose has a model that may talk there (rule 48): one that its entry names for it,
 * or any of the sign-ins, as Automatic takes those that no role was given (R-563).
 */
function modelKey(h: Host): Read {
  const allowed = h.optional('allowedChain');
  if (allowed === null) return { state: 'later' };
  const all = (h.optional('modelFacts')?.all() ?? []).map(({ ref }) => ref);
  const talks = h.store.readTx((r) => {
    const bySpace = new Map<string, ModelRef[]>();
    for (const { key, value } of itemsInForce(r, 'provider_entry')) {
      const v = value as { kind?: unknown; slug?: unknown; models?: unknown } | null;
      if (v?.kind !== 'model' || typeof v.slug !== 'string') continue;
      const space = key.slice(0, key.indexOf('/'));
      const provider = v.slug;
      const models = Array.isArray(v.models) ? (v.models as { model?: unknown; role?: unknown }[]) : [];
      const primary = models.flatMap((m) =>
        typeof m.model === 'string' && m.role === 'primary' ? [{ provider, model: m.model }] : [],
      );
      bySpace.set(space, [...(bySpace.get(space) ?? all), ...primary]);
    }
    return bySpace;
  });
  if (talks.size === 0) {
    const key = h.store.readTx((r) => r.prepare(KEY_THERE).get());
    return key === undefined
      ? next('Sign in to a model: with a plan, or with a key.')
      : next(`“${String(key['label'])}” is on your Mac. Allow it among the sign-ins.`);
  }
  const missing = [...talks].filter(([space, chain]) => {
    const dataClass = space === 'work' ? ('work' as const) : ('personal' as const);
    return allowed(chain, { spaces: [space], dataClass, private: false, health: false }).length === 0;
  });
  return missing.length === 0
    ? DONE
    : next(`No model may answer in ${missing.map(([space]) => space).join(' and ')} yet.`);
}
