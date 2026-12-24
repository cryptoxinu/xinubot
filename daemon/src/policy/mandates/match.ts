import type { Condition, Subject } from '@xinu/proto';
import { countingTime } from '../../engine/periods.ts';
import type { Row } from '../../store/index.ts';
import { type Case, handleOf, sameJson } from '../case.ts';
import { peopleReached } from '../duplicates.ts';
import { type GrantRow, checkGrant, readGrant } from '../grants.ts';
import { contactsGroup, repliedToRule } from '../registries.ts';
import { perDayOf, submitsOf, usedToday, usesOf } from './counts.ts';
import { checkMandate, digestOf, everydayOf, findMandate, type Mandate } from './rows.ts';

/** Whether everybody whom this act reaches belongs to what the subject names. Equal, or a class that code resolves. */
export function subjectFits(c: Case, s: Subject): boolean {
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
      const isIn = contactsGroup();
      return isIn !== undefined && all((h) => isIn(c.t, s.group, { account: s.account, handle: h }));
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

/** The mandate whose terms count for this run: the one it is bound to, else the everyday one of its bot here. */
export function mandateFor(c: Case): Mandate | null {
  const { mandate, bot, space } = c.run;
  if (mandate === undefined) return everydayOf(c.t, bot, space);
  const m = findMandate(c.t, mandate);
  return m?.space === space ? m : null;
}

/** The terms of that mandate for this operation that count at this moment. */
export function termsFor(c: Case, tool: string, operation: string): GrantRow[] {
  let m: Mandate | null;
  let named: ReadonlySet<string>;
  const at = countingTime(c.t, c.now);
  try {
    m = mandateFor(c);
    if (m === null) return [];
    named = new Set(checkMandate(c.t, m, at).grants);
  } catch {
    return []; // one that does not check is as if it were not there
  }
  const { id, bot, space } = m;
  const isTerm = (row: Row, g: GrantRow): boolean =>
    named.has(digestOf(row)) && g.body.mandateId === id && g.body.bot === bot && g.body.space === space;
  return c.t
    .prepare(
      "SELECT * FROM grants WHERE mandate_id = ? AND state = 'in_force' AND tool = ? AND operation = ? ORDER BY rowid",
    )
    .all([id, tool, operation])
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
  if (errand !== undefined && errand.notAfter <= countingTime(c.t, c.now)) return false;
  if (conditions.includes('errand') && submitsOf(c.t, g.line) >= (errand?.submits ?? 0)) return false;
  if (!conditions.includes('same_text')) return true;
  const id =
    c.keys === null ? null : { ...c.keys, intentId: c.a.intentId ?? '', actionId: c.a.actionId ?? null };
  return id !== null && peopleReached(c.t, id, c.recipients, c.now) <= (g.sameText ?? 0);
}

/** The number that this act would pass today, by name; null when it fits. */
export function overADay(c: Case, g: GrantRow): string | null {
  const most = perDayOf(c.t, g, c.where.kind);
  if (most === null) return null;
  const used = usedToday(c.t, g.line, c.now);
  const mine = usesOf(c.a.target as Record<string, never>, c.a);
  return used + mine > most.perDay ? most.limit : null;
}
