import { X509Certificate } from 'node:crypto';
import type { DateRow } from '@xinu/proto';
import shipped from '../../data/ages.json' with { type: 'json' };
import { BUILT_AT } from '../build-info.ts';
import type { Reader } from '../engine/rows.ts';
import { SHIPPED } from '../models/vendor-list.ts';
import root from './trusted-root.json' with { type: 'json' };

const DAY = 24 * 60 * 60_000;
/** A model that answered within this time counts as one that a bot uses. */
const IN_USE_MS = 30 * DAY;
/** Prices and limits that nobody has read for so long are said to be old (`prices.ts`). */
const LISTS_MS = 90 * DAY;
/** So long a build may stand without a newer one. What it depends on ages, and nobody else would say so (L95, rule 41). */
const CARE_MS = 120 * DAY;
const NEWER = 'Install the newest version of Xinu Bot, on the page "Update".';

export interface Ages {
  node: { major: number; ends: string };
  models: { maker: string; ends: { on: string; ids: string[] }[] }[];
}
interface Authority {
  certChain: { certificates: { rawBytes: string }[] };
  validFor: { start: string; end?: string };
}
export interface Known {
  ages: Ages;
  /** When what proves the origin of an update ends. */
  proofEnds: number;
  /** When somebody last read the prices and limits of every maker. */
  listsRead: number;
  /** Null in a build of somebody who is at work on it. */
  builtAt: number | null;
}

/** Each kind of authority has one that signs today. Once a certificate of it has ended, no new release can be checked. */
export function proofEnds(authorities: readonly (readonly Authority[])[]): number {
  return Math.min(
    ...authorities.map((kind) =>
      Math.max(
        ...kind
          .filter((a) => a.validFor.end === undefined)
          .map(({ certChain }) =>
            Math.min(
              ...certChain.certificates.map((c) =>
                Date.parse(new X509Certificate(Buffer.from(c.rawBytes, 'base64')).validTo),
              ),
            ),
          ),
      ),
    ),
  );
}
export const known = (): Known => ({
  ages: shipped,
  proofEnds: proofEnds([root.certificateAuthorities, root.timestampAuthorities]),
  listsRead: Math.min(
    ...SHIPPED.vendors.flatMap((v) => [v.limitsFrom.on, v.pricesFrom.on]).map((on) => Date.parse(on)),
  ),
  builtAt: BUILT_AT,
});

const modelsInUse = (r: Reader, now: number): Set<string> =>
  new Set(
    r
      .prepare('SELECT DISTINCT model FROM usage WHERE created_at >= ?')
      .all([now - IN_USE_MS])
      .map((row) => String(row['model'])),
  );
const month = new Intl.DateTimeFormat('en', { month: 'long', year: 'numeric', timeZone: 'UTC' });

/** What ends by itself, whether or not somebody touches Xinu Bot (L95, rule 37). */
export function agesOf(r: Reader, now: number, k: Known): DateRow[] {
  const used = modelsInUse(r, now);
  const ending = k.ages.models.flatMap(({ ends }) =>
    ends.flatMap(({ on, ids }) => ids.filter((id) => used.has(id)).map((id) => ({ id, at: Date.parse(on) }))),
  );
  return [
    {
      ...{ kind: 'runtime', name: 'Node, on which Xinu Bot runs', at: Date.parse(k.ages.node.ends) },
      action: NEWER,
    },
    {
      ...{ kind: 'update_proof', name: 'What proves where an update comes from', at: k.proofEnds },
      action: `${NEWER} After that day a new one can only be installed at the Mac.`,
    },
    ...ending.map(({ id, at }) => ({
      ...{ kind: 'model_end', name: `The model ${id}`, at },
      action: 'Its maker ends it. Choose another one for your bots, on the page "Models".',
    })),
    {
      ...{ kind: 'price_list', name: 'The list of models and prices', at: k.listsRead + LISTS_MS },
      action: `From that day on it counts as old, and a cost may be wrong. ${NEWER}`,
    },
    // Its name is a sentence, so it is no row before it is true.
    ...(k.builtAt === null || k.builtAt + CARE_MS > now
      ? []
      : [
          {
            ...{ kind: 'care', at: k.builtAt + CARE_MS },
            name: `Nobody has looked after Xinu Bot since ${month.format(k.builtAt)}`,
            action:
              'It still works, but what it depends on gets old. Ask for a new version: docs/MAINTAIN.md in its code says how one is made.',
          },
        ]),
  ];
}

/** What is told on the page before it ends. Of the others only what is over. */
const AHEAD_MS = 60 * DAY;
const AHEAD: ReadonlySet<string> = new Set([
  ...['runtime', 'update_proof', 'model_end'],
  ...['phone build', 'mac_profile', 'membership'],
]);
const OVER: ReadonlySet<string> = new Set(['price_list', 'care']);

/** Of all dates those that have to do with the upkeep of Xinu Bot, once they are near. */
export const upkeepOf = (rows: readonly DateRow[], now: number): DateRow[] =>
  rows.filter(({ kind, at }) => (AHEAD.has(kind) ? at - AHEAD_MS <= now : OVER.has(kind) && at <= now));
