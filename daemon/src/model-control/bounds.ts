import type { Reader } from '../engine/rows.ts';
import { ALL, spent } from '../engine/usage.ts';
import { dayOf, ownerZone } from '../engine/zone.ts';
import { XinuError } from '../errors.ts';
import type { KnownKind } from '../models/facts.ts';
import { ceilingOf } from '../policy/signed-items.ts';
import type { Tx } from '../store/index.ts';

/** From this part of the limit of a day on Automatic is careful, unless the owner names an amount. */
const CAREFUL_SHARE = 0.6;

/** What the owner lets Automatic do (R-563). That it may take one of the class `top` is signed, and stands in the entry. */
export interface Bounds {
  /** The families that it does not take, by `familyId`. */
  off: ReadonlySet<string>;
  /** The company that is asked before the others. */
  askFirst: string | null;
  carefulFromMicro: number | null;
  /** The day for which the owner lifted that. */
  strongDay: string | null;
}
/** Null and missing are different things: null takes a value away. */
export interface BoundsChange {
  on?: readonly string[];
  off?: readonly string[];
  askFirst?: string | null;
  carefulFromMicro?: number | null;
  strongToday?: boolean;
}

/** Where the owner's switch for a model stands: one for its family, or for itself where its vendor has none. */
export const familyId = (k: Pick<KnownKind, 'vendor' | 'family' | 'ref'>): string =>
  `${k.vendor.id}/${k.family ?? k.ref.model}`;

export function readBounds(r: Reader): Bounds {
  const row = r.prepare('SELECT * FROM model_bounds WHERE id = 1').get();
  if (row === undefined) return { off: new Set(), askFirst: null, carefulFromMicro: null, strongDay: null };
  const text = (v: unknown): string | null => (typeof v === 'string' ? v : null);
  return {
    off: new Set(JSON.parse(String(row['families_off'])) as string[]),
    askFirst: text(row['ask_first']),
    carefulFromMicro: row['careful_from_micro'] === null ? null : Number(row['careful_from_micro']),
    strongDay: text(row['strong_day']),
  };
}

export function changeBounds(t: Tx, c: BoundsChange, now: number): void {
  const before = readBounds(t);
  const day = ceilingOf(t, 'day');
  if (c.carefulFromMicro != null && day !== null && c.carefulFromMicro > day)
    throw new XinuError('invalid_argument', 'this is more than the limit of the day', {
      ...{ field: 'carefulFromMicro', dayLimitMicro: day },
    });
  const off = new Set([...before.off, ...(c.off ?? [])]);
  for (const id of c.on ?? []) off.delete(id);
  const { askFirst = before.askFirst, carefulFromMicro = before.carefulFromMicro } = c;
  const today = dayOf(now, ownerZone(t)).name;
  const strongDay = c.strongToday === undefined ? before.strongDay : c.strongToday ? today : null;
  t.prepare(
    `INSERT INTO model_bounds (id, families_off, ask_first, careful_from_micro, strong_day, created_at, updated_at)
     VALUES (1, ?1, ?2, ?3, ?4, ?5, ?5) ON CONFLICT (id) DO UPDATE SET families_off = ?1, ask_first = ?2,
       careful_from_micro = ?3, strong_day = ?4, updated_at = ?5`,
  ).run([JSON.stringify([...off].sort()), askFirst, carefulFromMicro, strongDay, now]);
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
  const day = dayOf(now, ownerZone(r));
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
