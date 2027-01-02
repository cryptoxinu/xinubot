import type { Condition, Subject } from '@xinu/proto';
import { timeFor } from '../../engine/periods.ts';
import type { Row } from '../../store/index.ts';
import { type Case, handleOf, sameJson } from '../case.ts';
import { peopleReached } from '../duplicates.ts';
import { type GrantRow, checkGrant, readGrant } from '../grants.ts';
import { seesNoMore } from '../readers.ts';
import { repliedToRule } from '../registries.ts';
import { forRun } from './audience.ts';
import { perDayOf, submitsOf, usedToday, usesOf } from './counts.ts';
import { reachedBy } from './groups.ts';
import { isForOnce, ownOf } from './own.ts';
import { checkMandate, digestOf, everydayOf, findMandate, type Mandate } from './rows.ts';

/** Whether everybody whom this act reaches belongs to what the subject of this grant names. Equal, or a class that code resolves. */
export function subjectFits(c: Case, grant: string, s: Subject): boolean {
  if (s.kind === 'calendar') {
    const isThis = c.subjects.some(
      (x) => x.kind === 'calendar' && x.account === s.account && x.calendar === s.calendar,
    );
    return isThis && seesNoMore(c.a.store, s);
  }
  if (c.subjects.some((x) => sameJson(x, s))) return true;
  const { recipients } = c;
  if (recipients.length === 0 || !('account' in s) || recipients.some((p) => p.account !== s.account))
    return false;
  const all = (fn: (handle: string) => boolean): boolean => recipients.every((p) => fn(p.handle));
  switch (s.kind) {
    case 'recipients': {
      const named = new Set(s.handles.map(handleOf));
      return named.size === recipients.length && all((h) => named.has(h));
    }
    case 'people': {
      const named = new Set(s.handles.map(handleOf));
      return all((h) => named.has(h));
    }
    case 'domain':
      return all((h) => h.slice(h.lastIndexOf('@') + 1) === s.domain.toLowerCase() && h.includes('@'));
    case 'contacts_group': {
      const known = reachedBy(c.t, grant, s);
      return all((h) => known.has(h));
    }
    case 'wrote_first': {
      // Only where a connector has checked who wrote; what a tool says of it alone is nothing.
      const wrote = new Set(
        repliedToRule(c.where.kind ?? '') === undefined ? [] : (c.a.repliedTo ?? []).map(handleOf),
      );
      return all((h) => wrote.has(h));
    }
    case 'account':
    case 'contact':
    case 'conversation':
      return false; // equal, or not at all
  }
}

interface Counting {
  m: Mandate;
  /** Of these terms alone, where not all count. */
  of?: (g: GrantRow) => boolean;
}
/**
 * The mandates whose terms count for this run: the one it is bound to, else the everyday one of its bot here. A private
 * talk has one of its own before that. What it has made of a shared mandate counts at once in the run that began under
 * that, in its place.
 */
function mandatesFor(c: Case): Counting[] {
  const { id, mandate, bot, space } = c.run;
  if (mandate === undefined) {
    const whose = forRun(c.t, id);
    const own = whose === null ? null : everydayOf(c.t, bot, space, whose);
    return [own, everydayOf(c.t, bot, space)].flatMap((m) => (m === null ? [] : [{ m }]));
  }
  const m = findMandate(c.t, mandate);
  if (m?.space !== space) return [];
  const own = m.privateTo === undefined ? ownOf(c.t, m.id, forRun(c.t, id)) : null;
  return own === null ? [{ m }] : [{ m: own }, { m, of: isForOnce }];
}

/** The time by which a sheet and its numbers count for this act. */
const timeOf = (c: Case): number => timeFor(c.t, c.now, c.run.attended);

/** The terms of these mandates for this operation that count at this moment. */
export const termsFor = (c: Case, tool: string, operation: string): GrantRow[] =>
  termsWhere(c, 'tool = ? AND operation = ?', [tool, operation]);

/** Whether a term of these mandates, for whatever tool, names one of these sites. */
export const hasSite = (c: Case, origins: readonly [string, string]): boolean =>
  termsWhere(
    c,
    "json_extract(subject, '$.kind') = 'site' AND json_extract(subject, '$.origin') IN (?, ?)",
    origins,
  ).length > 0;

function termsWhere(c: Case, where: string, values: readonly string[]): GrantRow[] {
  try {
    return mandatesFor(c).flatMap(({ m, of = () => true }) => termsOf(c, m, where, values).filter(of));
  } catch {
    return []; // one that cannot be read is as if it were not there
  }
}
function termsOf(c: Case, m: Mandate, where: string, values: readonly string[]): GrantRow[] {
  let named: ReadonlySet<string>;
  const at = timeOf(c);
  try {
    named = new Set(checkMandate(c.t, m, at).grants);
  } catch {
    return []; // one that does not check is as if it were not there
  }
  const { id, bot, space } = m;
  const isTerm = (row: Row, g: GrantRow): boolean =>
    named.has(digestOf(row)) && g.body.mandateId === id && g.body.bot === bot && g.body.space === space;
  return c.t
    .prepare(`SELECT * FROM grants WHERE mandate_id = ? AND state = 'in_force' AND ${where} ORDER BY rowid`)
    .all([id, ...values])
    .flatMap((row) => {
      try {
        const g = readGrant(row);
        checkGrant(c.t, g, at);
        return isTerm(row, g) ? [g] : [];
      } catch {
        return [];
      }
    });
}

/** Whether the term answers every one of these reasons to ask (R-154). A grant for a task answers none. */
export function answers(c: Case, g: GrantRow, conditions: readonly Condition[]): boolean {
  const { covers = [], errand } = g.body;
  if (!conditions.every((x) => covers.includes(x))) return false;
  if (errand !== undefined && errand.notAfter <= timeOf(c)) return false;
  if (conditions.includes('errand') && submitsOf(c.t, g.line) >= (errand?.submits ?? 0)) return false;
  if (!conditions.includes('same_text')) return true;
  const { keys, a } = c;
  const id = keys === null ? null : { ...keys, actionId: a.actionId ?? null };
  return id !== null && peopleReached(c.t, id, c.recipients, c.now) <= (g.sameText ?? 0);
}

const mineOf = (a: Case['a']): number => usesOf(a.target as Record<string, never>, a);

/** The number that this act would pass today, by name; null when it fits. `unsure`: nobody knows what the day has seen. */
export function overADay(c: Case, g: GrantRow): string | null {
  const most = perDayOf(c.t, g, c.where.kind);
  if (most === null) return null;
  const used = usedToday(c.t, g.line, timeOf(c), c.run.attended);
  if (!Number.isFinite(used)) return 'unsure';
  return used + mineOf(c.a) > most.perDay ? most.limit : null;
}
