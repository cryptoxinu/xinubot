import type { Condition, GrantSwitch, MandateOffer, TermDraft } from '@xinu/proto';
import { attendedTime } from '../../engine/periods.ts';
import { findRun } from '../../engine/rows.ts';
import type { Action } from '../../engine/types.ts';
import { XinuError } from '../../errors.ts';
import type { Tx } from '../../store/index.ts';
import { omit, sameJson } from '../case.ts';
import { DISCLOSE, readGrant, toldServer } from '../grants.ts';
import { forRun } from './audience.ts';
import { usedToday, usesOf } from './counts.ts';
import { type Draft, draftsWhere } from './drafts.ts';
import type { Want } from './draw.ts';
import type { MandateParts } from './parts.ts';
import { everydayOf, findMandate, goneSigner } from './rows.ts';
import { draw } from './stage.ts';

export interface FromNowOn {
  offer: MandateOffer;
  /** The sheet has no room, so this is the sheet as it is, to be edited (rule 23). */
  isFull: boolean;
}

/** The sheet that "From now on" on this card signs. It is drawn from the action by code, and kept while the card waits. */
export function openFor(t: Pick<Tx, 'prepare'>, actionId: string): Draft | null {
  return draftsWhere(t, "action_id = ? AND state = 'open'", [actionId])[0] ?? null;
}

/** The highest number that a term can state (07, `TermDraft`). */
const MOST_A_DAY = 1000;

/**
 * Rule 23: the sheet that this work stands under with one term more, which answers the same question the next time. Null
 * when no such term can be signed. `conditions`: the reasons of step 4 that it answers; `covers`: the switches that it
 * shows; `limitedBy`: the term whose number of the day alone stopped the act, which then gets a higher one.
 */
export function fromNowOn(
  p: MandateParts,
  t: Tx,
  a: Action,
  o: { conditions: readonly Condition[]; covers: readonly GrantSwitch[]; limitedBy?: string },
): FromNowOn | null {
  const [sheet, term] = [sheetFor(t, a), termFor(p, t, a, o)];
  if (sheet === null || term === null) return null;
  // A server may be told what the chat has read, whatever that is. That covers itself and has no switches (R-539).
  const tells = term.operation === DISCLOSE ? { tells: term.tool } : {};
  const switches = term.operation === DISCLOSE ? [] : [...o.covers];
  // What else stands beside outside content can never be told by a term, so none would answer this again (rule 18).
  if (a.labels.untrusted && switches.includes('disclosure')) return null;
  const there = openFor(t, a.id);
  const isThis = (x: TermDraft): boolean =>
    x.tool === term.tool && x.operation === term.operation && sameJson(x.subject, term.subject);
  const add = (there?.want.add ?? [term]).map((x) => (isThis(x) ? { ...x, covers: term.covers ?? [] } : x));
  const rest = omit<Want, 'again'>(there?.want ?? sheet, 'again');
  const why = o.limitedBy === undefined ? 'from_now_on' : 'number';
  const drawn = (want: Want): MandateOffer =>
    t.savepoint(() =>
      draw(p, t, {
        ...{ id: there?.id ?? p.newId('prp'), want, why, labels: a.labels },
        ...{ bot: a.bot, space: a.space, untrusted: a.labels.untrusted, runId: a.runId, actionId: a.id },
        ...(there === null ? {} : { offer: there.offer }),
      }),
    ).offer;
  // A sheet of a private talk that was drawn from a full shared one has its own terms already, and no room for this one.
  if (rest.from !== undefined && !add.some(isThis)) return { offer: drawn({ ...rest, add }), isFull: true };
  try {
    return { offer: drawn({ ...rest, add, switches, ...tells }), isFull: false };
  } catch (e) {
    if (!(e instanceof XinuError)) throw e;
    if (e.details?.['reason'] !== 'sheet_full') return null;
  }
  return { offer: drawn(omit(rest, 'add')), isFull: true };
}

/**
 * The sheet whose terms count for this work: that of its mandate, else the everyday one of its bot. Null where neither can
 * take a term now: nothing that the owner allows for one piece of work goes to another, and what a device had signed that
 * was removed since is signed again alone.
 */
function sheetFor(t: Tx, a: Action): Want | null {
  const { bot, space } = a;
  const id = findRun(t, a.runId)?.mandate;
  if (id !== undefined) {
    const m = findMandate(t, id);
    const isOpen = m?.state === 'in_force' && m.bot === bot && m.space === space;
    return isOpen ? { bot, space, mandateId: id } : null;
  }
  const m = everydayOf(t, bot, space, forRun(t, a.runId));
  return m !== null && goneSigner(t, m.id, []) !== null ? null : { bot, space, everyday: true };
}

function termFor(
  p: MandateParts,
  t: Tx,
  a: Action,
  o: { conditions: readonly Condition[]; limitedBy?: string },
): TermDraft | null {
  const { tool, operation, target, facts } = a;
  if (o.limitedBy === undefined) {
    const { subject } = facts;
    if (subject === null) return null;
    const server = o.conditions.length === 0 ? toldServer(a) : null;
    if (server !== null) return { tool: server, operation: DISCLOSE, subject, covers: [] };
    return { tool, operation, subject, covers: [...o.conditions] };
  }
  const row = t.prepare("SELECT * FROM grants WHERE id = ? AND state = 'in_force'").get([o.limitedBy]);
  if (row === undefined) return null;
  const { body, line, perDay = MOST_A_DAY } = readGrant(row);
  const used = usedToday(t, line, attendedTime(t, p.clock.now()), true);
  const mine = usesOf(target as Record<string, never>, facts);
  const more = Math.min(MOST_A_DAY, Math.max(2 * perDay, used + mine));
  if (more <= perDay || more < used + mine) return null;
  return { tool, operation, subject: body.subject, covers: body.covers ?? [], perDay: more };
}
