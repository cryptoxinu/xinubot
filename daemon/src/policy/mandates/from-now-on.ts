import type { Condition, GrantSwitch, MandateOffer } from '@xinu/proto';
import type { Action } from '../../engine/types.ts';
import { XinuError } from '../../errors.ts';
import type { Tx } from '../../store/index.ts';
import { omit, sameJson } from '../case.ts';
import { type Draft, draftsWhere } from './drafts.ts';
import type { Want } from './draw.ts';
import type { MandateParts } from './parts.ts';
import { draw } from './stage.ts';

export interface FromNowOn {
  offer: MandateOffer;
  /** The everyday sheet has no room, so this is the sheet as it is, to be edited (rule 23). */
  isFull: boolean;
}

/** The sheet that "From now on" on this card signs. It is drawn from the action by code, and kept while the card waits. */
export function openFor(t: Pick<Tx, 'prepare'>, actionId: string): Draft | null {
  return draftsWhere(t, "action_id = ? AND state = 'open'", [actionId])[0] ?? null;
}

/**
 * Rule 23: the everyday mandate of the bot with one term more, which answers the same question the next time. Null when no
 * such term can be signed. `conditions`: the reasons of step 4 that it answers; `covers`: the switches that it shows.
 */
export function fromNowOn(
  p: MandateParts,
  t: Tx,
  a: Action,
  o: { conditions: readonly Condition[]; covers: readonly GrantSwitch[] },
): FromNowOn | null {
  const { subject } = a.facts;
  // What stands beside outside content can never be told by a term, so none would answer this again (rule 18).
  if (subject === null || (a.labels.untrusted && o.covers.includes('disclosure'))) return null;
  const term = { tool: a.tool, operation: a.operation, subject, covers: [...o.conditions] };
  const there = openFor(t, a.id);
  const isThis = (x: { tool: string; operation: string; subject: unknown }): boolean =>
    x.tool === a.tool && x.operation === a.operation && sameJson(x.subject, subject);
  const add = (there?.want.add ?? [term]).map((x) => (isThis(x) ? { ...x, covers: term.covers } : x));
  const rest = omit<Want, 'again'>(there?.want ?? { bot: a.bot, space: a.space, everyday: true }, 'again');
  const drawn = (want: Want): MandateOffer =>
    t.savepoint(() =>
      draw(p, t, {
        ...{ id: there?.id ?? p.newId('prp'), want, why: 'from_now_on', labels: a.labels },
        ...{ bot: a.bot, space: a.space, untrusted: a.labels.untrusted, runId: a.runId, actionId: a.id },
        ...(there === null ? {} : { offer: there.offer }),
      }),
    ).offer;
  try {
    return { offer: drawn({ ...rest, add, switches: [...o.covers] }), isFull: false };
  } catch (e) {
    if (!(e instanceof XinuError)) throw e;
    if (e.details?.['reason'] !== 'sheet_full') return null;
  }
  return { offer: drawn(omit(rest, 'add')), isFull: true };
}
