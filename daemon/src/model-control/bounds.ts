import { periodsNow } from '../engine/periods.ts';
import type { Reader } from '../engine/rows.ts';
import { ALL, spent } from '../engine/usage.ts';
import { XinuError } from '../errors.ts';
import type { KnownKind } from '../models/facts.ts';
import type { Disowned } from '../gateway/ports.ts';
import { type AccountGroup, CLAUDE_PROXY, type SwitchMode, switchMode } from '../models/switch-policy.ts';
import { PLAN_RUNTIMES } from '../models/types.ts';
import { ceilingOf } from '../policy/signed-items.ts';
import type { Tx } from '../store/index.ts';

/** From this part of the limit of a day on Automatic is careful, unless the owner names an amount. */
const CAREFUL_SHARE = 0.6;

/** The plan or proxy that the owner has put first at its company, and when. A model that they choose after that counts more. */
export interface FirstPlan {
  account: string;
  at: number;
}
export type FirstPlans = Partial<Record<AccountGroup, FirstPlan>>;

/** What the owner lets Automatic do (R-563). That it may take one of the class `top` is signed, and stands in the entry. */
export interface Bounds {
  /** The families that it does not take, by `familyId`. */
  off: ReadonlySet<string>;
  /** The company that is asked before the others. */
  askFirst: string | null;
  carefulFromMicro: number | null;
  /** The day for which the owner lifted that. */
  strongDay: string | null;
  /** Whether it goes on with another plan of the same company by itself when one has reached its limit (R-148). */
  switching: SwitchMode;
  firstPlans: FirstPlans;
}
/** Null and missing are different things: null takes a value away. */
export interface BoundsChange {
  on?: readonly string[];
  off?: readonly string[];
  askFirst?: string | null;
  carefulFromMicro?: number | null;
  strongToday?: boolean;
  switching?: SwitchMode;
  /** This plan is asked first at its company from now on. */
  first?: { runtime: AccountGroup; account: string };
}

/** Where the owner's switch for a model stands: one for its family, or for itself where its vendor has none. */
export const familyId = (k: Pick<KnownKind, 'vendor' | 'family' | 'ref'>): string =>
  `${k.vendor.id}/${k.family ?? k.ref.model}`;

export function readBounds(r: Reader): Bounds {
  const row = r.prepare('SELECT * FROM model_bounds WHERE id = 1').get();
  if (row === undefined)
    return {
      ...{ off: new Set(), askFirst: null, carefulFromMicro: null, strongDay: null },
      ...{ switching: 'manual', firstPlans: {} },
    };
  const text = (v: unknown): string | null => (typeof v === 'string' ? v : null);
  return {
    off: new Set(JSON.parse(String(row['families_off'])) as string[]),
    askFirst: text(row['ask_first']),
    carefulFromMicro: row['careful_from_micro'] === null ? null : Number(row['careful_from_micro']),
    strongDay: text(row['strong_day']),
    switching: switchMode(r),
    firstPlans: firstPlansIn(JSON.parse(String(row['first_plans']))),
  };
}
function firstPlansIn(v: unknown): FirstPlans {
  const all = typeof v === 'object' && v !== null ? (v as Record<string, Partial<FirstPlan> | null>) : {};
  return Object.fromEntries(
    [...PLAN_RUNTIMES, CLAUDE_PROXY].flatMap((runtime) => {
      const { account, at } = all[runtime] ?? {};
      return typeof account === 'string' && typeof at === 'number' ? [[runtime, { account, at }]] : [];
    }),
  );
}

/** As a row keeps them. */
type Kept = Omit<Bounds, 'off'> & { off: string[] };
/** One that was kept before there was a choice between accounts says nothing of it. */
type KeptThen = Omit<Kept, 'switching' | 'firstPlans'> & Partial<Pick<Kept, 'switching' | 'firstPlans'>>;
/** Who changed them, and how they were before. */
interface Change {
  by: string;
  before: KeptThen;
}
const kept = (b: Bounds): Kept => ({ ...b, off: [...b.off].sort() });
const changesIn = (r: Reader): Change[] =>
  JSON.parse(
    String(r.prepare('SELECT changes FROM model_bounds WHERE id = 1').get()?.['changes'] ?? '[]'),
  ) as Change[];
const isAskedAbout = (r: Reader, deviceId: string): boolean =>
  r.prepare('SELECT 1 FROM device_deeds WHERE device_id = ?').get([deviceId]) !== undefined;

/** With the change of a device that is the owner's, how it was before the ones of others is no longer wanted. */
function changesWith(t: Tx, by: string, before: Bounds): Change[] {
  const all = changesIn(t);
  const last = all.at(-1);
  if (last === undefined || !isAskedAbout(t, last.by)) return [{ by, before: kept(before) }];
  return last.by === by ? all : [...all, { by, before: kept(before) }];
}

function put(t: Tx, b: KeptThen, changes: readonly Change[], now: number): void {
  t.prepare(
    `INSERT INTO model_bounds (id, families_off, ask_first, careful_from_micro, strong_day, changes, created_at, updated_at,
       switching, first_plans)
     VALUES (1, ?1, ?2, ?3, ?4, ?5, ?6, ?6, ?7, ?8) ON CONFLICT (id) DO UPDATE SET families_off = ?1, ask_first = ?2,
       careful_from_micro = ?3, strong_day = ?4, changes = ?5, updated_at = ?6, switching = ?7, first_plans = ?8`,
  ).run([
    ...[JSON.stringify(b.off), b.askFirst, b.carefulFromMicro, b.strongDay],
    ...[JSON.stringify(changes), now, b.switching ?? 'manual', JSON.stringify(b.firstPlans ?? {})],
  ]);
}

/** Puts them back to how they were before devices that were never the owner's. What the owner has said since stays. */
export function takeBackBounds(
  t: Tx,
  { devices, deeds }: Pick<Disowned, 'devices' | 'deeds'>,
  now: number,
): string[] {
  const left = changesIn(t);
  let before: KeptThen | undefined;
  for (let last = left.at(-1); last !== undefined && devices.includes(last.by); last = left.at(-1)) {
    before = last.before;
    left.pop();
  }
  if (before !== undefined) {
    put(t, before, left, now);
    return ['What Automatic may take is again as you had it.'];
  }
  return deeds.some((d) => d.route === 'POST /models/automatic')
    ? ['It changed what Automatic may take, and that was changed again since. Look at it under your models.']
    : [];
}

export function changeBounds(t: Tx, c: BoundsChange, by: string, now: number): void {
  const before = readBounds(t);
  const day = ceilingOf(t, 'day');
  if (c.carefulFromMicro != null && day !== null && c.carefulFromMicro > day)
    throw new XinuError('invalid_argument', 'this is more than the limit of the day', {
      ...{ field: 'carefulFromMicro', dayLimitMicro: day },
    });
  const off = new Set([...before.off, ...(c.off ?? [])]);
  for (const id of c.on ?? []) off.delete(id);
  const { askFirst = before.askFirst, carefulFromMicro = before.carefulFromMicro } = c;
  const { switching = before.switching, first } = c;
  const firstPlans: FirstPlans =
    first === undefined
      ? before.firstPlans
      : { ...before.firstPlans, [first.runtime]: { account: first.account, at: now } };
  const today = periodsNow(t, now).day.name;
  const strongDay = c.strongToday === undefined ? before.strongDay : c.strongToday ? today : null;
  const after = { off, askFirst, carefulFromMicro, strongDay, switching, firstPlans };
  put(t, kept(after), changesWith(t, by, before), now);
}

/** How the money of today stands. */
export interface Today {
  dayLimit: number | null;
  spent: number;
  /** Null: nothing makes it careful. */
  carefulFrom: number | null;
  isPreset: boolean;
  /** The owner lifted it until the day ends. */
  isLifted: boolean;
  isCareful: boolean;
}
export function todayOf(r: Reader, b: Bounds, now: number): Today {
  const { day } = periodsNow(r, now);
  const dayLimit = ceilingOf(r, 'day');
  const used = spent(r, { ...ALL, period: day });
  const isPreset = b.carefulFromMicro === null;
  const carefulFrom = b.carefulFromMicro ?? (dayLimit === null ? null : Math.floor(dayLimit * CAREFUL_SHARE));
  const isLifted = b.strongDay === day.name;
  return {
    ...{ dayLimit, spent: used, carefulFrom, isPreset, isLifted },
    isCareful: carefulFrom !== null && !isLifted && used >= carefulFrom,
  };
}
